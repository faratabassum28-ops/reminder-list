import express from "express";
import mongoose from "mongoose";
import Task from "../models/Task.js";
import Holiday from "../models/Holiday.js";
import TaskInstance from "../models/TaskInstance.js";
import { getSettings } from "../models/Settings.js";
import { generateOccurrencesForTask } from "../utils/generateOccurrences.js";
import { requireAdmin } from "../middleware/auth.js";
import { cacheGet, cacheSet, cacheDel, memo, getDataVersion } from "../utils/cache.js";
import { getDoerMaps } from "../utils/lookups.js";

const router = express.Router();

async function loadGenerationContext() {
  const settings = await getSettings();
  const holidays = await Holiday.find().lean();
  const holidaySet = new Set(
    holidays.map((h) => new Date(h.date).toISOString().slice(0, 10))
  );
  return { settings, holidaySet };
}

// GET all tasks (Task List sheet) — same reasoning as the Doers cache
// above: this list is fetched by nearly every page, so it's cached for 5
// minutes and invalidated below on every write.
//
// Members only see tasks whose default assignee is their own Doer record
// (matched by email, same pattern used for Master's edit permission) —
// admins see the full catalog. The underlying list is still cached as one
// shared "tasks:all" entry (it's the same data for everyone); the
// per-member filtering happens in memory after the cache read/load, so it
// costs nothing extra in the database.
router.get("/", async (req, res) => {
  let all = await cacheGet("tasks:all");
  if (!all) {
    all = await Task.find().populate("defaultAssignee").sort({ taskId: 1 }).lean();
    cacheSet("tasks:all", all, 300); // fire-and-forget
  }
  if (req.user.role === "admin") return res.json(all);
  res.json(all.filter((t) => t.defaultAssignee?.email === req.user.email));
});

// Which tasks have a reminder scheduled inside a date window — powers the
// Task List's Today / Tomorrow / Last Week / Next Week / From–To filters.
// GET /api/tasks/scheduled?plannedFrom=<ISO>&plannedTo=<ISO>  (to = exclusive)
// Returns { ids: [taskId, ...] }. Open to every signed-in user; a member's
// answer only covers reminders assigned to their own Doer record, same
// scoping as Master.
router.get("/scheduled", async (req, res) => {
  try {
    const from = req.query.plannedFrom ? new Date(String(req.query.plannedFrom)) : null;
    const to = req.query.plannedTo ? new Date(String(req.query.plannedTo)) : null;
    if ((from && isNaN(from)) || (to && isNaN(to))) return res.status(400).json({ error: "Invalid date range" });
    if (!from && !to) return res.json({ ids: null });

    const filter = { planned: {} };
    if (from) filter.planned.$gte = from;
    if (to) filter.planned.$lt = to;

    let scope = "admin";
    if (req.user.role !== "admin") {
      const { byEmail } = await getDoerMaps();
      const doer = byEmail.get(String(req.user.email || "").toLowerCase());
      filter.doer = doer ? doer._id : "000000000000000000000000";
      scope = `u:${req.user.email}`;
    }

    const key = `tasks:scheduled:${getDataVersion()}:${scope}:${from?.getTime() || ""}:${to?.getTime() || ""}`;
    const ids = await memo(key, 15_000, async () => (await TaskInstance.distinct("task", filter)).map(String));
    res.json({ ids });
  } catch (err) {
    console.error("[tasks/scheduled]", err);
    res.status(500).json({ error: err.message });
  }
});

// CREATE task — taskId is assigned automatically (one higher than the
// current highest), never taken from the request, so there's no ID field
// to fill in or collide with on the Add Task form. Structural/setup data,
// so admin-only, same reasoning as Doers.
router.post("/", requireAdmin, async (req, res) => {
  try {
    const last = await Task.findOne().sort({ taskId: -1 }).lean();
    const taskId = (last?.taskId || 0) + 1;
    const task = await Task.create({ ...req.body, taskId });
    // If this task has a start date + default assignee, seed its upcoming
    // Master occurrences immediately rather than waiting for the next
    // Master page visit.
    const { settings, holidaySet } = await loadGenerationContext();
    await generateOccurrencesForTask(task, settings, holidaySet);
    await cacheDel("tasks:all");
    res.status(201).json(task);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// UPDATE task — used both by Task List (toggling active) and by Master's
// "Edit" modal (changing name/department/assignee/frequency/start date on
// the recurring definition). When the schedule itself changes (frequency or
// startDate), any not-yet-done occurrences generated under the old schedule
// are cleared out and regenerated from the new anchor, so Master and the
// Dashboard/Consolidated totals reflect the new plan instead of a stale one
// sitting alongside it. Completed occurrences (actual already set) are
// history and are never touched. A plain re-assignment (defaultAssignee
// only, schedule unchanged) instead just moves the still-pending
// occurrences over to the new assignee, keeping their existing dates.
router.put("/:id", requireAdmin, async (req, res) => {
  try {
    // taskId is immutable once assigned — ignore it even if sent.
    const { taskId, ...updates } = req.body;
    const scheduleChanged = "startDate" in updates || "frequency" in updates || "startTime" in updates || "dueTime" in updates;
    const assigneeChanged = "defaultAssignee" in updates;
    // A new/changed startDate or frequency means "restart the schedule from
    // here" — reset the resume bookmark so generation begins clean instead
    // of continuing an old sequence.
    if (scheduleChanged) updates.nextAnchor = null;

    const task = await Task.findByIdAndUpdate(req.params.id, updates, {
      new: true,
      runValidators: true,
    });
    if (!task) return res.status(404).json({ error: "Task not found" });

    let regenerated = 0;
    if (scheduleChanged) {
      const { deletedCount } = await TaskInstance.deleteMany({ task: task._id, actual: null });
      regenerated = deletedCount;
    } else if (assigneeChanged && task.defaultAssignee) {
      await TaskInstance.updateMany({ task: task._id, actual: null }, { doer: task.defaultAssignee });
    }

    // Picking up a new startDate/defaultAssignee/frequency, or reactivating
    // the task, should (re)start automatic generation — safe to call
    // unconditionally since it only ever tops up, never duplicates.
    const { settings, holidaySet } = await loadGenerationContext();
    await generateOccurrencesForTask(task, settings, holidaySet);
    await cacheDel("tasks:all");
    res.json({ ...task.toObject(), regenerated });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// DELETE (permanent) task — also deletes EVERY occurrence of that task in
// Master (pending, delayed and completed), so no orphan rows are left behind.
// Occurrences are removed first, so a failure part-way never leaves a
// Master row pointing at a task that no longer exists.
router.delete("/:id", requireAdmin, async (req, res) => {
  try {
    const task = await Task.findById(req.params.id);
    if (!task) return res.status(404).json({ error: "Task not found" });
    const { deletedCount } = await TaskInstance.deleteMany({ task: task._id });
    await Task.findByIdAndDelete(task._id);
    await cacheDel("tasks:all");
    res.json({ ok: true, deletedOccurrences: deletedCount });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// BULK DELETE — admins tick several tasks on the Task List and remove them in
// one go (no developer needed). Same rule as the single delete: every Master
// occurrence of each task goes too, so no orphan rows are left behind.
// POST /api/tasks/bulk-delete  { ids: [taskObjectId, ...] }
router.post("/bulk-delete", requireAdmin, async (req, res) => {
  try {
    const ids = Array.isArray(req.body?.ids) ? [...new Set(req.body.ids.map(String))] : [];
    if (!ids.length) return res.status(400).json({ error: "Select at least one task" });
    if (ids.length > 2000) return res.status(400).json({ error: "Too many tasks at once (max 2000)" });
    if (ids.some((id) => !mongoose.isValidObjectId(id))) return res.status(400).json({ error: "Invalid task id in selection" });
    const found = await Task.find({ _id: { $in: ids } }).select("_id").lean();
    const foundIds = found.map((t) => t._id);
    // Occurrences first, so a failure part-way never leaves a Master row pointing at a missing task.
    const { deletedCount: deletedOccurrences } = await TaskInstance.deleteMany({ task: { $in: foundIds } });
    const { deletedCount: deletedTasks } = await Task.deleteMany({ _id: { $in: foundIds } });
    await cacheDel("tasks:all");
    res.json({ ok: true, deletedTasks, deletedOccurrences });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
