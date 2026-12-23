// Attendance — the API, mounted at /api/attendance behind requireAuth + requireApp("attendance") (see ../server.js).
//
//   /me /count /notices          who am I here, the numbers for the app chooser, in-app notifications
//   /members /timelines          Admin: people and Work Timelines (the Coordinator can read them)
//   /holidays /settings          company holiday calendar (Admin edits, everyone reads) · departments + two rule switches
//   /grid                        the Coordinator's month grid: read, set one cell, "Mark all Present"
//   /leaves /approvals           raise / cancel a Leave Request, approve or reject it
//   /calendar                    a team member's own month, balance card and requests
//   /month                       Admin: month summary, type the monthly salaries, Lock / Unlock, Download Salary Sheet
//   /import/attendance           Admin: paste old attendance from the sheet (grid or one-row-per-day), preview, then import
import express from "express";
import { storedAppsOf } from "../utils/access.js";
import User from "../models/User.js";
import { leaveApproverIds, postLeaveSlack } from "../utils/leaveSlack.js";
import { AttProfile, AttTimeline, AttAssignment, AttDay, AttLeave, AttHoliday, AttLock, AttSettings, AttNotice, AttSalary, getSettings } from "./models.js";
import * as R from "./rules.js";
import { buildSalaryWorkbook, exportFileName } from "./export.js";
import {
  isId, sid, clean, who, needMark, needAdmin, wrap, myProfile, defaultApproverId, loadTimelines, loadAssignments, lockOf, lockedSet,
  monthData, personMonth, overlapFilter, usedAllowance, leaveContext, applyLeaveDays, clearLeaveDays, notify, leaveText,
} from "./service.js";

const router = express.Router();
const err = (res, code, message) => res.status(code).json({ error: message });
const monthParam = (req) => (R.isMonth(req.query.month) ? req.query.month : R.monthOf(R.todayIST()));

// ======================================================================================================================
// me · count · notices
// ======================================================================================================================
async function shapeMembers(profiles) {
  const [timelines, assignments, users] = await Promise.all([
    loadTimelines(), loadAssignments(profiles.map((p) => p._id)),
    User.find({ _id: { $in: profiles.flatMap((p) => [p.userId, p.teamLeaderId]).filter(Boolean) } }).select("name email attendanceRoles active").lean(),
  ]);
  const uById = new Map(users.map((u) => [sid(u), u]));
  const today = R.todayIST();
  return profiles.map((p) => {
    const asg = [...(assignments.get(sid(p)) || [])].sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? 1 : -1));
    const tl = R.timelineOn(asg, timelines, today);
    const eligible = R.allowanceEligible(p, tl);
    return {
      _id: sid(p), name: p.name, phone: p.phone || "", department: p.department || "", employmentType: p.employmentType, workMode: p.workMode,
      joiningDate: p.joiningDate || "", exitDate: p.exitDate || "", active: p.active !== false && !(p.exitDate && p.exitDate < today),
      userId: p.userId ? sid(p.userId) : "", userEmail: uById.get(sid(p.userId))?.email || "",
      teamLeaderId: p.teamLeaderId ? sid(p.teamLeaderId) : "", teamLeaderName: uById.get(sid(p.teamLeaderId))?.name || "",
      timelineId: tl ? tl._id : "", timelineName: tl?.name || "", effectiveFrom: asg[0]?.effectiveFrom || "", allowance: eligible,
      assignments: asg.map((a) => ({ effectiveFrom: a.effectiveFrom, timelineId: a.timelineId, timelineName: timelines.get(a.timelineId)?.name || "" })),
    };
  });
}

router.get("/me", wrap(async (req, res) => {
  const w = who(req);
  const [settings, profile, unread] = await Promise.all([getSettings(), myProfile(req), AttNotice.countDocuments({ userId: req.user._id, read: false })]);
  const today = R.todayIST();
  res.json({
    today, month: R.monthOf(today),
    roles: { admin: w.admin, coordinator: w.coordinator, leader: w.leader, canMark: w.canMark, canApprove: await canApprove(req, settings) },
    profile: profile ? (await shapeMembers([profile]))[0] : null,
    settings: { departments: settings.departments, shortLeaveMaxHours: settings.shortLeaveMaxHours, compForAll: settings.compForAll },
    unread,
  });
}));

// Numbers for the app chooser card and the sidebar badges.
router.get("/count", wrap(async (req, res) => {
  const w = who(req);
  const today = R.todayIST(), ym = R.monthOf(today);
  const out = { pending: 0, unread: 0, toMark: null, balance: null };
  out.unread = await AttNotice.countDocuments({ userId: req.user._id, read: false });
  if (await canApprove(req)) out.pending = await AttLeave.countDocuments({ status: "Pending", ...(await approvalScope(req, { pending: true })) });
  const mine = await myProfile(req);
  if (mine) {
    const data = await monthData([mine], ym);
    const pm = personMonth(mine, data, await getSettings());
    const used = await usedAllowance(mine._id, ym);
    out.balance = R.balanceOf(pm.eligible, used);
  }
  if (w.canMark) {
    const profiles = await AttProfile.find(overlapFilter(ym)).lean();
    const data = await monthData(profiles, ym);
    const settings = await getSettings();
    out.toMark = profiles.reduce((n, p) => n + (personMonth(p, data, settings).cells.find((c) => c.date === today)?.code === "" ? 1 : 0), 0);
  }
  res.json(out);
}));

router.get("/notices", wrap(async (req, res) => {
  const [rows, unread] = await Promise.all([AttNotice.find({ userId: req.user._id }).sort({ createdAt: -1 }).limit(30).lean(), AttNotice.countDocuments({ userId: req.user._id, read: false })]);
  res.json({ unread, rows: rows.map((n) => ({ _id: sid(n), title: n.title, body: n.body, link: n.link, read: n.read, createdAt: n.createdAt })) });
}));
router.post("/notices/read", wrap(async (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.filter(isId) : null;
  await AttNotice.updateMany({ userId: req.user._id, read: false, ...(ids ? { _id: { $in: ids } } : {}) }, { $set: { read: true } });
  res.json({ ok: true });
}));

// ======================================================================================================================
// settings · timelines · holidays · members (Admin manages; others read what they need)
// ======================================================================================================================
router.get("/settings", wrap(async (req, res) => res.json(await getSettings())));
router.put("/settings", needAdmin, wrap(async (req, res) => {
  const b = req.body || {};
  const set = {};
  if (b.departments !== undefined) {
    const list = [...new Set((Array.isArray(b.departments) ? b.departments : []).map((d) => clean(d, 80)).filter(Boolean))];
    if (!list.length) return err(res, 400, "Keep at least one department");
    set.departments = list;
  }
  if (b.shortLeaveMaxHours !== undefined) {
    const h = Number(b.shortLeaveMaxHours);
    if (!(h >= 0.5 && h <= 8)) return err(res, 400, "A Short Leave can be between 0.5 and 8 hours long");
    set.shortLeaveMaxHours = h;
  }
  if (b.compForAll !== undefined) set.compForAll = !!b.compForAll;
  await AttSettings.updateOne({ _id: "settings" }, { $set: set }, { upsert: true });
  res.json(await getSettings());
}));

// ---- who may approve leave (Admin) ----
const canOpenAttendance = (u) => storedAppsOf(u).includes("attendance");
const activeUsers = () => User.find({ active: { $ne: false } }).select("name email role apps").sort({ name: 1 }).lean();
router.get("/approvers", needAdmin, wrap(async (req, res) => {
  const people = (await activeUsers()).filter(canOpenAttendance).map((u) => ({ _id: sid(u), name: u.name, email: u.email }));
  const { approverIds } = await getSettings();
  res.json({ people, chosen: approverIds.filter((id) => people.some((p) => p._id === id)) });
}));
router.put("/approvers", needAdmin, wrap(async (req, res) => {
  const allowed = new Set((await activeUsers()).filter(canOpenAttendance).map(sid));
  const chosen = [...new Set((Array.isArray(req.body?.approverIds) ? req.body.approverIds : []).map(String))];
  if (chosen.some((id) => !allowed.has(id))) return err(res, 400, "Pick people who are active and have the Attendance app");
  if (chosen.length === 1) return err(res, 400, "Pick at least two approvers, so their own leave can be decided too");
  await AttSettings.updateOne({ _id: "settings" }, { $set: { approverIds: chosen } }, { upsert: true });
  res.json({ chosen });
}));

// ---- timelines ----
const shapeTimeline = (t, count = 0) => ({ _id: sid(t), name: t.name, startTime: t.startTime, endTime: t.endTime, workingDays: [...t.workingDays].sort(), allowanceApplies: t.allowanceApplies !== false, members: count });
function cleanTimeline(b) {
  const name = clean(b.name, 60);
  if (!name) return { error: "Give the Timeline a name" };
  if (!R.isTime(b.startTime) || !R.isTime(b.endTime)) return { error: "Enter the start and end time (HH:MM)" };
  const days = [...new Set((Array.isArray(b.workingDays) ? b.workingDays : []).map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort();
  if (!days.length) return { error: "Pick at least one working day" };
  return { value: { name, startTime: b.startTime, endTime: b.endTime, workingDays: days, allowanceApplies: b.allowanceApplies !== false } };
}
router.get("/timelines", wrap(async (req, res) => {
  const [list, counts] = await Promise.all([AttTimeline.find().sort({ name: 1 }).lean(), AttAssignment.aggregate([{ $sort: { effectiveFrom: -1 } }, { $group: { _id: "$profileId", timelineId: { $first: "$timelineId" } } }, { $group: { _id: "$timelineId", n: { $sum: 1 } } }])]);
  const by = new Map(counts.map((c) => [sid(c._id), c.n]));
  res.json(list.map((t) => shapeTimeline(t, by.get(sid(t)) || 0)));
}));
router.post("/timelines", needAdmin, wrap(async (req, res) => {
  const c = cleanTimeline(req.body || {});
  if (c.error) return err(res, 400, c.error);
  try { res.status(201).json(shapeTimeline(await AttTimeline.create(c.value))); } catch (e) { err(res, 400, e.code === 11000 ? "A Timeline with that name already exists" : e.message); }
}));
router.put("/timelines/:id", needAdmin, wrap(async (req, res) => {
  if (!isId(req.params.id)) return err(res, 404, "Not found");
  const c = cleanTimeline(req.body || {});
  if (c.error) return err(res, 400, c.error);
  try {
    const t = await AttTimeline.findByIdAndUpdate(req.params.id, { $set: c.value }, { new: true });
    if (!t) return err(res, 404, "Not found");
    res.json(shapeTimeline(t));
  } catch (e) { err(res, 400, e.code === 11000 ? "A Timeline with that name already exists" : e.message); }
}));
router.delete("/timelines/:id", needAdmin, wrap(async (req, res) => {
  if (!isId(req.params.id)) return err(res, 404, "Not found");
  if (await AttAssignment.exists({ timelineId: req.params.id })) return err(res, 409, "People are (or were) on this Timeline, so it can't be deleted. Edit it instead.");
  await AttTimeline.deleteOne({ _id: req.params.id });
  res.json({ ok: true });
}));

// ---- holidays ----
const shapeHoliday = (h) => ({ _id: sid(h), date: h.date, name: h.name, type: h.type, appliesTo: h.appliesTo || [] });
router.get("/holidays", wrap(async (req, res) => {
  const year = /^\d{4}$/.test(String(req.query.year || "")) ? String(req.query.year) : R.todayIST().slice(0, 4);
  const list = await AttHoliday.find({ date: { $gte: `${year}-01-01`, $lte: `${year}-12-31` } }).sort({ date: 1, name: 1 }).lean();
  res.json(list.map(shapeHoliday));
}));
async function cleanHoliday(b) {
  if (!R.isDate(b.date)) return { error: "Pick the date" };
  const name = clean(b.name, 80);
  if (!name) return { error: "Give the holiday a name" };
  const departments = (await getSettings()).departments;
  const appliesTo = [...new Set((Array.isArray(b.appliesTo) ? b.appliesTo : []).map((d) => clean(d, 80)).filter((d) => departments.includes(d)))];
  return { value: { date: b.date, name, type: b.type === "half" ? "half" : "full", appliesTo } };
}
router.post("/holidays", needAdmin, wrap(async (req, res) => {
  const c = await cleanHoliday(req.body || {});
  if (c.error) return err(res, 400, c.error);
  if (await lockOf(R.monthOf(c.value.date))) return err(res, 409, `${R.monthOf(c.value.date)} is locked. Unlock it first.`);
  res.status(201).json(shapeHoliday(await AttHoliday.create(c.value)));
}));
// Several holidays in one go. Every row is checked before anything is saved; ones already on the calendar are skipped.
router.post("/holidays/bulk", needAdmin, wrap(async (req, res) => {
  const { items, appliesTo } = req.body || {};
  if (!Array.isArray(items) || !items.length) return err(res, 400, "Add at least one holiday");
  if (items.length > 100) return err(res, 400, "Add up to 100 holidays at a time");
  const values = [];
  for (const [i, row] of items.entries()) {
    const c = await cleanHoliday({ ...row, appliesTo });
    if (c.error) return err(res, 400, `Row ${i + 1}: ${c.error}`);
    values.push(c.value);
  }
  const locked = await lockedSet([...new Set(values.map((v) => R.monthOf(v.date)))]);
  if (locked.size) return err(res, 409, `${[...locked][0]} is locked. Unlock it first.`);
  const keyOf = (h) => `${h.date}|${h.name.toLowerCase()}`;
  const existing = await AttHoliday.find({ date: { $in: values.map((v) => v.date) } }).lean();
  const seen = new Set(existing.map(keyOf));
  const fresh = values.filter((v) => !seen.has(keyOf(v)) && seen.add(keyOf(v)));
  if (fresh.length) await AttHoliday.insertMany(fresh);
  res.status(201).json({ added: fresh.length, skipped: values.length - fresh.length });
}));
router.put("/holidays/:id", needAdmin, wrap(async (req, res) => {
  if (!isId(req.params.id)) return err(res, 404, "Not found");
  const c = await cleanHoliday(req.body || {});
  if (c.error) return err(res, 400, c.error);
  const old = await AttHoliday.findById(req.params.id).lean();
  if (!old) return err(res, 404, "Not found");
  const locked = await lockedSet([R.monthOf(old.date), R.monthOf(c.value.date)]);
  if (locked.size) return err(res, 409, `${[...locked][0]} is locked. Unlock it first.`);
  res.json(shapeHoliday(await AttHoliday.findByIdAndUpdate(req.params.id, { $set: c.value }, { new: true })));
}));
router.delete("/holidays/:id", needAdmin, wrap(async (req, res) => {
  if (!isId(req.params.id)) return err(res, 404, "Not found");
  const old = await AttHoliday.findById(req.params.id).lean();
  if (!old) return res.json({ ok: true });
  if (await lockOf(R.monthOf(old.date))) return err(res, 409, `${R.monthOf(old.date)} is locked. Unlock it first.`);
  await AttHoliday.deleteOne({ _id: req.params.id });
  res.json({ ok: true });
}));

// ---- members ----
async function cleanMember(b, { creating, current }) {
  const out = {};
  const settings = await getSettings();
  if (creating || b.name !== undefined) { out.name = clean(b.name, 120); if (!out.name) return { error: "Name is required" }; }
  if (b.phone !== undefined) out.phone = clean(b.phone, 30);
  if (b.department !== undefined) out.department = clean(b.department, 80);
  if (b.employmentType !== undefined) { if (!R.EMPLOYMENT_TYPES.includes(b.employmentType)) return { error: "Pick the employment type" }; out.employmentType = b.employmentType; }
  if (b.workMode !== undefined) { if (!R.WORK_MODES.includes(b.workMode)) return { error: "Pick WFH, In Office or Hybrid" }; out.workMode = b.workMode; }
  for (const f of ["joiningDate", "exitDate"]) {
    if (b[f] !== undefined) {
      if (b[f] === "" || b[f] === null) out[f] = null;
      else if (!R.isDate(b[f])) return { error: `${f === "joiningDate" ? "Joining" : "Exit"} date is not valid` };
      else out[f] = b[f];
    }
  }
  if (creating && !out.joiningDate) return { error: "Enter the joining date (it decides which days count as 'not employed')" };
  const joining = out.joiningDate !== undefined ? out.joiningDate : current?.joiningDate;
  const exit = out.exitDate !== undefined ? out.exitDate : current?.exitDate;
  if (joining && exit && exit < joining) return { error: "The exit date is before the joining date" };
  if (b.userId !== undefined) {
    if (!b.userId) out.userId = null;
    else {
      if (!isId(b.userId) || !(await User.exists({ _id: b.userId }))) return { error: "That login does not exist" };
      const clash = await AttProfile.findOne({ userId: b.userId, ...(current ? { _id: { $ne: current._id } } : {}) }).lean();
      if (clash) return { error: `That login is already linked to ${clash.name}` };
      out.userId = b.userId;
    }
  }
  if (b.teamLeaderId !== undefined) {
    if (!b.teamLeaderId) out.teamLeaderId = null;
    else if (!isId(b.teamLeaderId) || !(await User.exists({ _id: b.teamLeaderId }))) return { error: "That approver does not exist" };
    else out.teamLeaderId = b.teamLeaderId;
  }
  if (b.active !== undefined) {
    out.active = !!b.active;
    if (!out.active && !(exit || current?.exitDate)) out.exitDate = R.todayIST(); // someone who leaves always has an exit date: it keeps past months right
    if (out.active && b.exitDate === undefined) out.exitDate = null; // coming back: the old exit date no longer applies
  }
  if (out.department && !settings.departments.includes(out.department)) await AttSettings.updateOne({ _id: "settings" }, { $addToSet: { departments: out.department } }, { upsert: true });
  return { value: out };
}
const setAssignment = (profileId, timelineId, effectiveFrom) => AttAssignment.updateOne({ profileId, effectiveFrom }, { $set: { timelineId } }, { upsert: true });

router.get("/members", needMark, wrap(async (req, res) => {
  const list = await AttProfile.find().sort({ name: 1 }).lean();
  res.json(await shapeMembers(list));
}));
// Logins that can still be linked to a person (Admin form).
router.get("/members/logins", needAdmin, wrap(async (req, res) => {
  const linked = await AttProfile.find({ userId: { $ne: null } }, "userId").lean();
  const users = await User.find({ active: { $ne: false }, _id: { $nin: linked.map((p) => p.userId) } }).select("name email").sort({ name: 1 }).lean();
  const approvers = await User.find({ active: { $ne: false }, $or: [{ role: "admin" }, { attendanceRoles: { $in: ["coordinator", "leader"] } }] }).select("name email attendanceRoles role").sort({ name: 1 }).lean();
  res.json({ logins: users.map((u) => ({ _id: sid(u), name: u.name, email: u.email })), approvers: approvers.map((u) => ({ _id: sid(u), name: u.name, email: u.email })) });
}));
router.post("/members", needAdmin, wrap(async (req, res) => {
  const b = req.body || {};
  const c = await cleanMember(b, { creating: true });
  if (c.error) return err(res, 400, c.error);
  if (!isId(b.timelineId) || !(await AttTimeline.exists({ _id: b.timelineId }))) return err(res, 400, "Pick a Work Timeline");
  const value = c.value;
  if (value.teamLeaderId === undefined) value.teamLeaderId = await defaultApproverId();
  const p = await AttProfile.create(value);
  await setAssignment(p._id, b.timelineId, R.isDate(b.effectiveFrom) ? b.effectiveFrom : value.joiningDate);
  res.status(201).json((await shapeMembers([p]))[0]);
}));
router.put("/members/:id", needAdmin, wrap(async (req, res) => {
  if (!isId(req.params.id)) return err(res, 404, "Not found");
  const cur = await AttProfile.findById(req.params.id);
  if (!cur) return err(res, 404, "Not found");
  const b = req.body || {};
  const c = await cleanMember(b, { creating: false, current: cur });
  if (c.error) return err(res, 400, c.error);
  if (b.timelineId) {
    if (!isId(b.timelineId) || !(await AttTimeline.exists({ _id: b.timelineId }))) return err(res, 400, "Pick a Work Timeline");
    const from = R.isDate(b.effectiveFrom) ? b.effectiveFrom : R.todayIST();
    const lockedLater = await AttLock.findOne({ month: { $gte: R.monthOf(from) } }).lean(); // changing hours from `from` onward would change a locked month
    if (lockedLater) return err(res, 409, `${lockedLater.month} is locked. Unlock it first, or pick a later date.`);
    await setAssignment(cur._id, b.timelineId, from);
  }
  Object.assign(cur, c.value);
  await cur.save();
  res.json((await shapeMembers([cur]))[0]);
}));

// Paste the people from the Attendance Sheet (copy the rows from Google Sheets). dryRun shows what would happen.
const HEADER_ALIAS = { name: "name", department: "department", dept: "department", timings: "timings", timing: "timings", timeline: "timings", type: "workMode", "work mode": "workMode", mode: "workMode", employment: "employmentType", "employment type": "employmentType", joining: "joiningDate", "joining date": "joiningDate", doj: "joiningDate", email: "email", phone: "phone" };
const DEFAULT_COLS = ["name", "department", "timings", "workMode", "employmentType", "joiningDate", "email", "phone"];
const fmtT = (t) => `${Number(t.slice(0, 2)) % 12 || 12}:${t.slice(3)}`;
router.post("/members/import", needAdmin, wrap(async (req, res) => {
  const text = String(req.body?.text || "");
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return err(res, 400, "Paste the rows first");
  if (lines.length > 300) return err(res, 400, "Paste at most 300 rows at a time");
  // Google Sheets gives tab-separated cells. Also accepted: commas, or one typed line such as "Tanvi Negi - 12:30 - 09:30 WFH".
  const TIME_RANGE = /(\d{1,2}\s*[.:]\s*\d{2}\s*(?:am|pm)?\s*(?:-|–|—|to)\s*\d{1,2}\s*[.:]?\s*(?:\d{2})?\s*(?:am|pm)?)/i;
  const split = (l) => {
    if (l.includes("\t")) return l.split("\t");
    if (l.includes(",")) return l.split(",");
    const m = l.match(TIME_RANGE);
    if (!m) return [l];
    const name = l.slice(0, m.index).replace(/[\s\-–—|:]+$/, "").trim();
    const rest = l.slice(m.index + m[0].length).replace(/^[\s\-–—|]+/, "").trim();
    return [name, "", m[1].trim(), rest];
  };
  let cols = DEFAULT_COLS;
  const first = split(lines[0]).map((x) => x.trim().toLowerCase());
  if (first.includes("name")) { cols = first.map((h) => HEADER_ALIAS[h] || "_"); lines.shift(); }

  const [timelines, existing, settings] = await Promise.all([loadTimelines(), AttProfile.find({}, "name").lean(), getSettings()]);
  const tlList = [...timelines.values()];
  const have = new Set(existing.map((p) => p.name.trim().toLowerCase()));
  const seen = new Set();
  const newTimelines = new Map(); // "09:30-18:30" -> { name, startTime, endTime }
  const rows = [];
  for (const line of lines) {
    const f = split(line).map((x) => x.trim());
    const get = (k) => f[cols.indexOf(k)] || "";
    const row = { name: get("name"), department: get("department"), timings: get("timings"), workMode: "WFH", employmentType: "Full-time", joiningDate: "", email: get("email").toLowerCase(), phone: get("phone"), timeline: "", status: "new", note: "" };
    if (!row.name) { row.status = "error"; row.note = "No name"; rows.push(row); continue; }
    const key = row.name.toLowerCase();
    if (have.has(key) || seen.has(key)) { row.status = "exists"; row.note = have.has(key) ? "Already in the app" : "Duplicate row"; rows.push(row); continue; }
    seen.add(key);
    const mode = get("workMode").toLowerCase();
    row.workMode = mode.includes("office") ? "In Office" : mode.includes("hybrid") ? "Hybrid" : "WFH";
    const emp = get("employmentType").toLowerCase();
    row.employmentType = emp.startsWith("part") ? "Part-time" : emp.startsWith("prob") ? "Probation" : emp.startsWith("intern") || /intern/i.test(row.department) ? "Intern" : "Full-time";
    const jd = get("joiningDate");
    if (jd) { if (R.isDate(jd)) row.joiningDate = jd; else { row.status = "error"; row.note = `Joining date "${jd}" should look like 2026-11-16`; rows.push(row); continue; } }
    // Timings -> a Timeline: the one with the same hours on Mon-Sat, else a new one; "set days" people get the Set Days template.
    const t = R.parseTimings(row.timings);
    if (t) {
      const hit = tlList.find((x) => x.startTime === t.start && x.endTime === t.end && x.workingDays.length === 6 && !x.workingDays.includes(0));
      if (hit) row.timeline = hit.name;
      else {
        const k = `${t.start}-${t.end}`;
        if (!newTimelines.has(k)) newTimelines.set(k, { name: `${fmtT(t.start)} to ${fmtT(t.end)}`, startTime: t.start, endTime: t.end, workingDays: [1, 2, 3, 4, 5, 6], allowanceApplies: true });
        row.timeline = newTimelines.get(k).name;
        row.note = "New Timeline will be created";
      }
    } else if (/mon|tue|wed|thu|fri|sat|set|days|mentor|advisor/i.test(row.timings + row.department)) {
      row.timeline = /fri/i.test(row.timings) && !/mon|sat/i.test(row.timings) ? "Set Days (Fri)" : "Set Days (Mon + Sat)";
      row.note = "Check the working days on the Timeline";
    } else { row.timeline = "Standard Day"; row.note = row.timings ? `Could not read the timings "${row.timings}", using Standard Day` : "No timings, using Standard Day"; }
    if (!timelines.size) row.note = "No Timelines exist yet";
    rows.push(row);
  }
  const todo = rows.filter((r) => r.status === "new");
  if (req.body?.dryRun !== false) return res.json({ dryRun: true, rows, willCreate: todo.length, newTimelines: [...newTimelines.values()].map((t) => t.name) });

  // commit
  const tlByName = new Map(tlList.map((t) => [t.name, t._id]));
  for (const t of newTimelines.values()) {
    const doc = await AttTimeline.findOneAndUpdate({ name: t.name }, { $setOnInsert: t }, { upsert: true, new: true });
    tlByName.set(t.name, sid(doc));
  }
  const approver = await defaultApproverId();
  const depts = new Set(settings.departments);
  let created = 0;
  for (const r of todo) {
    const user = r.email ? await User.findOne({ email: r.email }).select("_id").lean() : null;
    const taken = user ? await AttProfile.exists({ userId: user._id }) : true;
    const tlId = tlByName.get(r.timeline) || tlByName.get("Standard Day");
    if (!tlId) { r.status = "error"; r.note = "No Timeline to assign"; continue; }
    const p = await AttProfile.create({ name: r.name, department: r.department, phone: r.phone, workMode: r.workMode, employmentType: r.employmentType, joiningDate: r.joiningDate || null, userId: user && !taken ? user._id : null, teamLeaderId: approver });
    await setAssignment(p._id, tlId, r.joiningDate || "2000-01-01");
    if (r.department) depts.add(r.department);
    r.status = "created";
    created += 1;
  }
  await AttSettings.updateOne({ _id: "settings" }, { $set: { departments: [...depts] } }, { upsert: true });
  res.json({ dryRun: false, rows, created });
}));

// Pick team members from the hub's existing logins (tick as many as needed), with one set of details for all of them.
router.post("/members/from-users", needAdmin, wrap(async (req, res) => {
  const b = req.body || {};
  const ids = [...new Set((Array.isArray(b.userIds) ? b.userIds : []).map(String))].filter(isId);
  if (!ids.length) return err(res, 400, "Tick at least one person");
  if (ids.length > 100) return err(res, 400, "Pick at most 100 people at a time");
  if (!R.isDate(b.joiningDate)) return err(res, 400, "Enter the joining date");
  if (!isId(b.timelineId) || !(await AttTimeline.exists({ _id: b.timelineId }))) return err(res, 400, "Pick a Work Timeline");
  const employmentType = b.employmentType || "Full-time", workMode = b.workMode || "WFH";
  if (!R.EMPLOYMENT_TYPES.includes(employmentType)) return err(res, 400, "Pick the employment type");
  if (!R.WORK_MODES.includes(workMode)) return err(res, 400, "Pick WFH, In Office or Hybrid");
  const department = clean(b.department, 80);
  let approver = await defaultApproverId();
  if (b.teamLeaderId) { if (!isId(b.teamLeaderId) || !(await User.exists({ _id: b.teamLeaderId }))) return err(res, 400, "That approver does not exist"); approver = b.teamLeaderId; }
  const [users, linked] = await Promise.all([User.find({ _id: { $in: ids }, active: { $ne: false } }).select("name").lean(), AttProfile.find({ userId: { $in: ids } }, "userId").lean()]);
  const taken = new Set(linked.map((p) => sid(p.userId)));
  let created = 0, skipped = 0;
  for (const u of users) {
    if (taken.has(sid(u))) { skipped += 1; continue; }
    const p = await AttProfile.create({ name: u.name, userId: u._id, department, employmentType, workMode, joiningDate: b.joiningDate, teamLeaderId: approver });
    await setAssignment(p._id, b.timelineId, b.joiningDate);
    created += 1;
  }
  if (department) await AttSettings.updateOne({ _id: "settings" }, { $addToSet: { departments: department } }, { upsert: true });
  res.json({ created, skipped });
}));

// ======================================================================================================================
// import old attendance (Admin)
// ======================================================================================================================
// Paste from Google Sheets, either as the sheet's grid (Name, then one column per day 1..31, the month picked on screen) or as one row
// per day (Name, Date, Status). Dryrun first; the real import never touches a locked month, a day that came from a Leave Request,
// or (unless asked) a day that is already marked. Weekly offs / holidays are derived, so "WO" / "CH" / "-" / blank cells are skipped.
const IMPORT_SKIP = new Set(["", "-", "–", "—", "WO", "W/O", "OFF", "CH", "HH", "HOL", "HOLIDAY", "NA", "N/A"]);
const IMPORT_ALIAS = {
  F: "F", P: "F", PRESENT: "F", FULL: "F", FD: "F",
  H: "H", HD: "H", HALF: "H", "HALF DAY": "H", HALFDAY: "H",
  SL: "SL", "SHORT LEAVE": "SL",
  EH: "EH", PL: "EH", "PAID LEAVE": "EH", "EXTRA HOLIDAY": "EH",
  LC: "LC", CL: "LC", CASUAL: "LC", "CASUAL LEAVE": "LC",
  LE: "LE", EL: "LE", EMERGENCY: "LE", "EMERGENCY LEAVE": "LE",
  AU: "AU", A: "AU", AB: "AU", ABSENT: "AU",
  WW: "WW", WORKED: "WW",
  CO: "CO", "COMP OFF": "CO", "COMP-OFF": "CO", COMPOFF: "CO", "C/O": "CO",
};
function importCode(raw) {
  let t = String(raw ?? "").trim().toUpperCase().replace(/\s+/g, " ");
  if (IMPORT_SKIP.has(t)) return { skip: true };
  let part = "full";
  if (/^SL[- ]?M(ORNING)?$/.test(t)) return { status: "SL", part: "first" };
  if (/^SL[- ]?E(VENING)?$/.test(t)) return { status: "SL", part: "second" };
  if (/(½|1\/2|\.5)$/.test(t)) { part = "first"; t = t.replace(/(½|1\/2|\.5)$/, "").trim(); }
  const status = IMPORT_ALIAS[t];
  if (!status) return { unknown: String(raw).trim() };
  return { status, part: part !== "full" && (status === "LC" || status === "LE") ? part : "full" };
}
const importDate = (v) => {
  const t = String(v || "").trim();
  if (R.isDate(t)) return t;
  const m = t.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4})$/); // India: day first
  if (!m) return null;
  const d = `${m[3]}-${String(m[2]).padStart(2, "0")}-${String(m[1]).padStart(2, "0")}`;
  return R.isDate(d) ? d : null;
};
const nameKey = (n) => String(n || "").trim().replace(/\s+/g, " ").toLowerCase();

router.post("/import/attendance", needAdmin, wrap(async (req, res) => {
  const lines = String(req.body?.text || "").split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return err(res, 400, "Paste the rows first");
  if (lines.length > 20000) return err(res, 400, "Paste at most 20,000 rows at a time");
  const split = (l) => (l.includes("\t") ? l.split("\t") : l.split(",")).map((x) => x.trim());
  const rows = lines.map(split);
  const head = rows[0].map((x) => x.toLowerCase());
  const entries = []; // { name, date, raw }
  let format = "";

  if (head.some((h) => h === "name") && head.some((h) => h === "date") && head.some((h) => h === "status" || h === "code")) {
    format = "one row per day";
    const ni = head.indexOf("name"), di = head.indexOf("date"), si = head.findIndex((h) => h === "status" || h === "code");
    for (const r of rows.slice(1)) entries.push({ name: r[ni], date: importDate(r[di]), rawDate: r[di], raw: r[si] });
  } else {
    format = "sheet grid";
    const pickedMonth = R.isMonth(req.body?.month) ? req.body.month : "";
    const MON = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
    // "May 2026" / "June 2026" title cell -> "2026-05"
    const titleMonth = (c) => { const m = String(c || "").trim().match(/^([a-z]{3,9})\.?[\s,-]*(\d{4})$/i); const i = m ? MON.indexOf(m[1].slice(0, 3).toLowerCase()) : -1; return i >= 0 ? `${m[2]}-${String(i + 1).padStart(2, "0")}` : ""; };
    // a header row has the day numbers 1, 2, 3 ... in order
    const dayHeader = (r) => { const idx = []; r.forEach((c, i) => { if (/^\d{1,2}$/.test(c) && +c >= 1 && +c <= 31) idx.push(i); }); return idx.length >= 5 && +r[idx[0]] === 1 && +r[idx[1]] === 2 && +r[idx[2]] === 3 ? idx : null; };
    const hasHeader = rows.some(dayHeader);
    if (hasHeader) {
      // The sheet's one long tab: a block per month (title row "May 2026", then a header row with the days, then the people). Handles one block or many.
      let cur = pickedMonth, dayCols = [], dayNums = [], nameCol = 0;
      for (const r of rows) {
        const tm = r.map(titleMonth).find(Boolean);
        const dh = dayHeader(r);
        if (dh) {
          dayCols = dh; dayNums = dh.map((i) => +r[i]);
          const named = r.findIndex((c) => /^name$/i.test(c));
          nameCol = named >= 0 ? named : Math.max(0, r.findIndex((c, i) => i < dh[0] && c && !/^(s\.?\s*no\.?|sr\.?\s*no\.?|sl\.?\s*no\.?|sno|#)$/i.test(c)));
          continue;
        }
        if (tm) { cur = tm; continue; }
        if (!dayCols.length) continue;
        const name = r[nameCol];
        if (!name || /^(name|(mon|tue|wed|thu|fri|sat|sun)(day|sday|nesday|rsday|urday)?\.?)$/i.test(name) || titleMonth(name)) continue;
        if (!cur) return err(res, 400, "Pick the month (the paste has no month titles like \"May 2026\")");
        const dim = R.daysInMonth(cur);
        dayCols.forEach((ci, i) => { if (dayNums[i] <= dim) entries.push({ name, date: `${cur}-${String(dayNums[i]).padStart(2, "0")}`, raw: r[ci] ?? "" }); });
      }
    } else { // no header line at all: Name, then day 1, 2, 3 ... for the month picked
      if (!pickedMonth) return err(res, 400, "Pick the month this grid is for");
      const dim = R.daysInMonth(pickedMonth);
      let width = 0; for (const r of rows) width = Math.max(width, r.length);
      for (const r of rows) {
        const name = r[0];
        if (!name || /^(mon|tue|wed|thu|fri|sat|sun)(day|sday|nesday|rsday|urday)?\.?$/i.test(name)) continue;
        for (let day = 1; day <= Math.min(dim, width - 1); day++) entries.push({ name, date: `${pickedMonth}-${String(day).padStart(2, "0")}`, raw: r[day] ?? "" });
      }
    }
  }

  const today = R.todayIST();
  const profiles = await AttProfile.find({}, "name joiningDate exitDate").lean();
  const byName = new Map(profiles.map((p) => [nameKey(p.name), p]));
  const unmatched = new Set(), unknown = new Map(), badDates = new Set();
  const plan = new Map(); // "profileId|date" -> { profile, date, status, part }
  const stat = { cells: 0, notEmployed: 0, future: 0 };
  for (const e of entries) {
    if (!nameKey(e.name)) continue;
    const c = importCode(e.raw);
    if (c.skip) continue;
    if (c.unknown) { unknown.set(c.unknown, (unknown.get(c.unknown) || 0) + 1); continue; }
    if (!e.date) { badDates.add(e.rawDate || ""); continue; }
    const p = byName.get(nameKey(e.name));
    if (!p) { unmatched.add(String(e.name).trim()); continue; }
    stat.cells += 1;
    if (e.date > today) { stat.future += 1; continue; }
    if (!R.isEmployed(p, e.date)) { stat.notEmployed += 1; continue; }
    plan.set(`${sid(p)}|${e.date}`, { profileId: p._id, date: e.date, status: c.status === "F" && R.dowOf(e.date) === 0 ? "WW" : c.status, part: c.part }); // Present on a Sunday = worked on the weekly off
  }
  const months = [...new Set([...plan.values()].map((x) => R.monthOf(x.date)))].sort();
  const locked = [...(await lockedSet(months))].sort();
  const replace = !!req.body?.replace;
  const dates = [...plan.values()].map((x) => x.date).sort();
  const existing = dates.length ? await AttDay.find({ profileId: { $in: [...new Set([...plan.values()].map((x) => String(x.profileId)))] }, date: { $gte: dates[0], $lte: dates[dates.length - 1] } }, "profileId date leaveRequestId").lean() : [];
  const exMap = new Map(existing.map((d) => [`${sid(d.profileId)}|${d.date}`, d]));
  let skippedExisting = 0, skippedLinked = 0;
  const todo = [];
  for (const [k, v] of plan) {
    const ex = exMap.get(k);
    if (ex?.leaveRequestId) { skippedLinked += 1; continue; }
    if (ex && !replace) { skippedExisting += 1; continue; }
    todo.push(v);
  }
  const summary = {
    format, months, people: new Set(todo.map((x) => String(x.profileId))).size, cells: stat.cells, willWrite: todo.length, skippedExisting, skippedLinked,
    skippedNotEmployed: stat.notEmployed, skippedFuture: stat.future, lockedMonths: locked,
    unmatched: [...unmatched].slice(0, 40), unmatchedCount: unmatched.size,
    unknown: [...unknown].slice(0, 20).map(([value, count]) => ({ value, count })), badDates: [...badDates].slice(0, 5),
  };
  if (req.body?.dryRun !== false) return res.json({ dryRun: true, ...summary });
  if (locked.length) return err(res, 409, `${locked.join(", ")} ${locked.length === 1 ? "is" : "are"} locked. Unlock ${locked.length === 1 ? "it" : "them"} first.`);
  for (let i = 0; i < todo.length; i += 500) {
    await AttDay.bulkWrite(todo.slice(i, i + 500).map((x) => ({
      updateOne: { filter: { profileId: x.profileId, date: x.date }, update: { $set: { status: x.status, part: x.part, fromTime: "", toTime: "", leaveRequestId: null, updatedBy: req.user._id, updatedByName: `${req.user.name} (import)` } }, upsert: true },
    })));
  }
  res.json({ dryRun: false, ...summary, written: todo.length });
}));

// ======================================================================================================================
// grid
// ======================================================================================================================
const cellOut = (c) => {
  const o = { c: c.code };
  if (c.part && c.part !== "full") o.p = c.part;
  if (c.fromTime) { o.f = c.fromTime; o.t = c.toTime; }
  if (c.leaveId) o.l = c.leaveId;
  if (c.by) o.by = c.by;
  if (c.at) o.at = c.at;
  if (c.name) o.n = c.name;
  if (c.base && c.base !== c.code) o.b = c.base; // the day underneath a mark: WO weekly off, CH holiday, HH half-day holiday
  return o;
};

router.get("/grid", needMark, wrap(async (req, res) => {
  const ym = monthParam(req);
  const today = R.todayIST();
  const settings = await getSettings();
  const dept = clean(req.query.department, 80);
  const profiles = await AttProfile.find({ ...overlapFilter(ym), ...(dept ? { department: dept } : {}) }).sort({ department: 1, name: 1 }).lean();
  const data = await monthData(profiles, ym);
  const lock = await lockOf(ym);
  const rows = profiles.map((p) => {
    const pm = personMonth(p, data, settings);
    const cells = {};
    for (const c of pm.cells) cells[c.date] = cellOut(c);
    return { profileId: sid(p), name: p.name, department: p.department || "", employmentType: p.employmentType, workMode: p.workMode, timeline: pm.timeline?.name || "", allowance: pm.eligible, cells, totals: pm.totals };
  });
  res.json({
    month: ym, today, locked: !!lock, lock: lock ? { by: lock.lockedByName, at: lock.lockedAt } : null,
    editable: !lock && R.editableMonth(ym, today),
    days: R.monthDates(ym).map((date) => ({ date, dow: R.dowOf(date), future: date > today, holidays: (data.holidays.byDate.get(date) || []).map((h) => ({ name: h.name, type: h.type, appliesTo: h.appliesTo || [] })) })),
    departments: settings.departments, rows,
  });
}));

// Shared guard for every grid write: the month must be open for the Coordinator and the date must not be in the future.
async function gridGuard(date) {
  const today = R.todayIST();
  if (!R.isDate(date)) return "Pick a valid date";
  if (date > today) return "You can only mark today or earlier days";
  const ym = R.monthOf(date);
  if (await lockOf(ym)) return `${ym} is locked. Only Admin can unlock it.`;
  if (!R.editableMonth(ym, today)) return "Only the current and the previous month can be edited";
  return "";
}

router.put("/grid/cell", needMark, wrap(async (req, res) => {
  const { profileId, date } = req.body || {};
  const status = String(req.body?.status || "");
  if (!isId(profileId)) return err(res, 400, "Pick a person");
  const guard = await gridGuard(date);
  if (guard) return err(res, 409, guard);
  const profile = await AttProfile.findById(profileId).lean();
  if (!profile) return err(res, 404, "Person not found");
  if (!R.isEmployed(profile, date)) return err(res, 400, "That day is before joining or after the exit date");

  const existing = await AttDay.findOne({ profileId, date }).lean();
  if (existing?.leaveRequestId) return err(res, 409, "This day comes from a Leave Request. Cancel the request (Approvals page) to change it.");

  const ym = R.monthOf(date);
  const data = await monthData([profile], ym);
  const asg = data.assignments.get(sid(profile)) || [];
  const base = R.cellOn(profile, date, undefined, data.holidays.byDate.get(date), R.timelineOn(asg, data.timelines, date)); // what the day is without a mark

  if (status === "") {
    await AttDay.deleteOne({ profileId, date });
  } else {
    const allowed = base.code === "WO" ? R.GRID_WEEKLYOFF_CODES : base.code === "CH" ? R.GRID_OFFDAY_CODES : R.GRID_WORKDAY_CODES;
    if (!allowed.includes(status)) return err(res, 400, base.code === "WO" ? "On a weekly off you can mark Present, Casual Leave, Emergency Leave or Short Leave" : base.code === "CH" ? "On a company holiday the only mark is Present (worked)" : `"${status}" can't be marked here`);
    // LC / LE can be a half day; Short Leave can be a Morning ("first") or Evening ("second") slot.
    let part = String(req.body?.part || "full");
    if (!["full", "first", "second"].includes(part) || !(status === "LC" || status === "LE" || status === "SL")) part = "full";
    let fromTime = "", toTime = "";
    if (status === "SL" && (req.body?.fromTime || req.body?.toTime)) {
      fromTime = String(req.body.fromTime || ""); toTime = String(req.body.toTime || "");
      if (!R.isTime(fromTime) || !R.isTime(toTime) || R.minutes(toTime) <= R.minutes(fromTime)) return err(res, 400, "Short Leave: enter a valid from and to time");
    }
    await AttDay.updateOne({ profileId, date }, { $set: { status, part, fromTime, toTime, leaveRequestId: null, updatedBy: req.user._id, updatedByName: req.user.name } }, { upsert: true });
  }
  const fresh = await monthData([profile], ym);
  const pm = personMonth(profile, fresh, await getSettings());
  res.json({ cell: cellOut(pm.cells.find((c) => c.date === date)), totals: pm.totals });
}));

// "Mark all Present": F for everyone who is employed that day and has nothing there yet (no leave, weekly off, holiday or earlier mark).
router.post("/grid/mark-all", needMark, wrap(async (req, res) => {
  const date = req.body?.date || R.todayIST();
  const guard = await gridGuard(date);
  if (guard) return err(res, 409, guard);
  const ym = R.monthOf(date);
  const dept = clean(req.body?.department, 80);
  const profiles = await AttProfile.find({ ...overlapFilter(ym), ...(dept ? { department: dept } : {}) }).lean();
  const data = await monthData(profiles, ym);
  const settings = await getSettings();
  const ops = [];
  for (const p of profiles) {
    const cell = personMonth(p, data, settings).cells.find((c) => c.date === date);
    if (cell?.code === "") ops.push({ updateOne: { filter: { profileId: p._id, date }, update: { $set: { status: "F", part: "full", fromTime: "", toTime: "", leaveRequestId: null, updatedBy: req.user._id, updatedByName: req.user.name } }, upsert: true } });
  }
  if (ops.length) await AttDay.bulkWrite(ops);
  res.json({ marked: ops.length, date });
}));

// ======================================================================================================================
// leave requests
// ======================================================================================================================
const shapeLeave = (l, p, users) => ({
  _id: sid(l), profileId: sid(l.profileId), name: p?.name || "", department: p?.department || "", type: l.type, label: R.LEAVE_LABEL[l.type], startDate: l.startDate, endDate: l.endDate,
  part: l.part, fromTime: l.fromTime, toTime: l.toTime, reason: l.reason, status: l.status, text: leaveText(l),
  approverName: users.get(sid(l.approverId))?.name || "", decidedByName: l.decidedByName || "", decisionNote: l.decisionNote || "", decidedAt: l.decidedAt,
  createdAt: l.createdAt, createdByName: l.createdByName || "", days: R.eachDate(l.startDate, l.endDate).length,
});
async function shapeLeaves(list) {
  const [profiles, users] = await Promise.all([
    AttProfile.find({ _id: { $in: list.map((l) => l.profileId) } }).lean(),
    User.find({ _id: { $in: list.flatMap((l) => [l.approverId]).filter(Boolean) } }).select("name").lean(),
  ]);
  const pBy = new Map(profiles.map((p) => [sid(p), p]));
  const uBy = new Map(users.map((u) => [sid(u), u]));
  return list.map((l) => shapeLeave(l, pBy.get(sid(l.profileId)), uBy));
}

// Whose requests the signed-in person may see and decide: everyone's at launch if Coordinator, else the people they lead.
// With { pending: true } (waiting requests) your own request is never included: nobody approves their own leave.
async function canApprove(req, settings) {
  const { approverIds } = settings || (await getSettings());
  if (approverIds.length) return approverIds.includes(String(req.user._id));
  const w = who(req);
  return w.coordinator || w.leader || w.admin;
}

async function approvalScope(req, { pending = false } = {}) {
  const w = who(req);
  // "Your own" goes by whose leave it is, not by who typed it in.
  const mine = pending ? await myProfile(req) : null;
  const notMine = mine ? { profileId: { $ne: mine._id } } : {};
  // Approvers picked in Approval Settings replace every other rule: they decide all requests, nobody else does.
  const { approverIds } = await getSettings();
  if (approverIds.length) return approverIds.includes(String(req.user._id)) ? notMine : { _id: null };
  if (w.coordinator) return notMine;
  const or = [{ approverId: req.user._id }];
  // Admin steps in so a request is never stuck: nobody was named as approver, or the named approver is the person asking.
  if (w.admin) or.push({ approverId: null }, { $expr: { $eq: ["$approverId", "$createdBy"] } });
  return { ...notMine, $or: or };
}

router.get("/leaves/mine", wrap(async (req, res) => {
  const mine = await myProfile(req);
  if (!mine) return res.json([]);
  const q = { profileId: mine._id };
  if (R.isMonth(req.query.month)) Object.assign(q, { startDate: { $lte: R.monthEnd(req.query.month) }, endDate: { $gte: R.monthStart(req.query.month) } });
  const list = await AttLeave.find(q).sort({ startDate: -1, createdAt: -1 }).limit(100).lean();
  res.json(await shapeLeaves(list));
}));

router.get("/leaves/balance", wrap(async (req, res) => {
  const ym = monthParam(req);
  let profile = await myProfile(req);
  if (isId(req.query.profileId) && who(req).canMark) profile = await AttProfile.findById(req.query.profileId);
  if (!profile) return res.json({ hasProfile: false, month: ym });
  const data = await monthData([profile], ym);
  const pm = personMonth(profile, data, await getSettings());
  res.json({ hasProfile: true, month: ym, ...R.balanceOf(pm.eligible, await usedAllowance(profile._id, ym)), shortLeaveMaxHours: (await getSettings()).shortLeaveMaxHours });
}));

router.post("/leaves", wrap(async (req, res) => {
  const w = who(req);
  const b = req.body || {};
  let profile = await myProfile(req);
  let onBehalf = false;
  if (b.profileId && (!profile || sid(profile) !== String(b.profileId))) {
    if (!w.canMark) return err(res, 403, "You can only raise leave for yourself");
    if (!isId(b.profileId)) return err(res, 400, "Pick a person");
    profile = await AttProfile.findById(b.profileId);
    onBehalf = true;
  }
  if (!profile) return err(res, 400, "Your login isn't linked to a team-member profile yet. Ask Admin to link it.");
  const today = R.todayIST();
  const start = R.isDate(b.startDate) ? b.startDate : today;
  const end = R.isDate(b.endDate) && b.endDate >= start ? b.endDate : start;
  if (R.dayDiff(start, end) > 30) return err(res, 400, "A request can cover at most 31 days");
  const ctx = await leaveContext(profile, start, end, { today });
  const plan = R.planLeave(b, ctx);
  if (!plan.ok) return err(res, 400, plan.error);

  // With approvers picked in Approval Settings, no single person is named on the request.
  let approverId = (await getSettings()).approverIds.length ? null : profile.teamLeaderId || (await defaultApproverId());
  if (approverId && profile.userId && sid(approverId) === sid(profile.userId)) approverId = null; // nobody approves their own leave: Admin steps in
  const n = plan.normalized;
  const leave = await AttLeave.create({
    profileId: profile._id, ...n, status: "Pending", approverId,
    createdBy: req.user._id, createdByName: req.user.name,
  });
  // One process for every leave, whoever raised it: it waits for approval, approvers are told and Slack gets the message.
  const approverIds = await leaveApproverIds(approverId, profile.userId);
  for (const id of approverIds) await notify(id, `${profile.name} asked for leave`, `${leaveText(leave)}${n.reason ? ` · "${n.reason}"` : ""}`, "/attendance/approvals");
  if (onBehalf) await notify(profile.userId, `${R.LEAVE_LABEL[n.type]} raised for you`, `${leaveText(leave)} (by ${req.user.name}), waiting for approval`, "/attendance/calendar");
  void postLeaveSlack({ leaveId: sid(leave), name: profile.name, text: leaveText(leave), reason: n.reason, approverIds }); // not awaited: Slack never delays or fails the request
  res.status(201).json((await shapeLeaves([leave]))[0]);
}));

router.post("/leaves/:id/cancel", wrap(async (req, res) => {
  if (!isId(req.params.id)) return err(res, 404, "Not found");
  const l = await AttLeave.findById(req.params.id);
  if (!l) return err(res, 404, "Not found");
  const profile = await AttProfile.findById(l.profileId).lean();
  const w = who(req);
  const owner = profile?.userId && sid(profile.userId) === String(req.user._id);
  if (!owner && !w.canMark) return err(res, 403, "Only the person, the Coordinator or Admin can cancel a request");
  if (l.status === "Cancelled" || l.status === "Rejected") return err(res, 409, `That request is already ${l.status.toLowerCase()}`);
  const today = R.todayIST();
  if (l.status === "Approved") {
    if (!w.canMark && l.startDate <= today) return err(res, 409, "This leave has already started. Ask the Coordinator.");
    const locked = await lockedSet([...new Set(R.eachDate(l.startDate, l.endDate).map(R.monthOf))]);
    if (locked.size) return err(res, 409, `${[...locked][0]} is locked. Only Admin can unlock it.`);
    await clearLeaveDays(l._id);
  }
  const wasApproved = l.status === "Approved";
  l.status = "Cancelled";
  l.cancelledAt = new Date();
  await l.save();
  if (owner) for (const id of await leaveApproverIds(l.approverId, profile.userId)) await notify(id, `${profile.name} cancelled a leave`, leaveText(l), "/attendance/approvals");
  if (!owner && profile?.userId) await notify(profile.userId, `Your ${R.LEAVE_LABEL[l.type]} was cancelled`, `${leaveText(l)} (by ${req.user.name})`, "/attendance/calendar");
  res.json({ ...(await shapeLeaves([l]))[0], wasApproved });
}));

router.get("/approvals", wrap(async (req, res) => {
  if (!(await canApprove(req))) return err(res, 403, "You are not a leave approver");
  const decided = req.query.status === "decided";
  const q = { ...(await approvalScope(req, { pending: !decided })), status: decided ? { $in: ["Approved", "Rejected", "Cancelled"] } : "Pending" };
  const list = await AttLeave.find(q).sort(decided ? { updatedAt: -1 } : { startDate: 1, createdAt: 1 }).limit(decided ? 80 : 200).lean();
  const out = await shapeLeaves(list);
  // Show what the allowance looks like for Extra Holiday / Short Leave so the approver can see context.
  if (!decided) {
    const settings = await getSettings();
    for (const l of out) {
      if (l.type !== "EH" && l.type !== "SL") continue;
      const p = await AttProfile.findById(l.profileId).lean();
      if (!p) continue;
      const ym = R.monthOf(l.startDate);
      const data = await monthData([p], ym);
      const pm = personMonth(p, data, settings);
      const used = await usedAllowance(p._id, ym);
      const bal = R.balanceOf(pm.eligible, used);
      l.balanceNote = `${R.LEAVE_LABEL[l.type]}: ${bal[l.type].used} of ${bal[l.type].total} used in ${ym}`;
    }
  }
  res.json(out);
}));

// One decision, used by the website and by the Slack buttons, so the same rules apply to both.
export async function decideLeave(user, id, decision, note) {
  if (!isId(id)) return { code: 404, error: "Not found" };
  const l = await AttLeave.findById(id);
  if (!l) return { code: 404, error: "Not found" };
  const scope = await approvalScope({ user }, { pending: true });
  const allowed = await AttLeave.exists({ _id: l._id, ...scope });
  if (!allowed) return { code: 403, error: "This request is not yours to decide" };
  if (l.status !== "Pending") return { code: 409, error: `This request is already ${l.status.toLowerCase()}`, leave: l };
  const profile = await AttProfile.findById(l.profileId);
  if (!profile) return { code: 404, error: "Person not found" };

  if (decision === "approve") {
    const ctx = await leaveContext(profile, l.startDate, l.endDate, { today: R.todayIST(), isDecision: true, exceptLeaveId: l._id });
    const plan = R.planLeave({ type: l.type, startDate: l.startDate, endDate: l.endDate, part: l.part, fromTime: l.fromTime, toTime: l.toTime, reason: l.reason || "-" }, ctx);
    if (!plan.ok) return { code: 409, error: `Can't approve: ${plan.error}` };
    await applyLeaveDays(l, plan.dates, user);
  }
  l.status = decision === "approve" ? "Approved" : "Rejected";
  l.decidedBy = user._id; l.decidedByName = user.name; l.decidedAt = new Date(); l.decisionNote = note;
  await l.save();
  await notify(profile.userId, `Your ${R.LEAVE_LABEL[l.type]} was ${l.status.toLowerCase()}`, `${leaveText(l)}${note ? ` · ${note}` : ""}`, "/attendance/calendar");
  return { leave: l, profile };
}

router.post("/leaves/:id/decide", wrap(async (req, res) => {
  const decision = req.body?.decision;
  if (!["approve", "reject"].includes(decision)) return err(res, 400, "Approve or reject");
  const note = clean(req.body?.note, 300);
  if (decision === "reject" && !note) return err(res, 400, "Give a one-line reason for rejecting");
  const out = await decideLeave(req.user, req.params.id, decision, note);
  if (out.error) return err(res, out.code, out.error);
  res.json((await shapeLeaves([out.leave]))[0]);
}));

// ======================================================================================================================
// a team member's own month
// ======================================================================================================================
router.get("/calendar", wrap(async (req, res) => {
  const ym = monthParam(req);
  const today = R.todayIST();
  const profile = await myProfile(req);
  if (!profile) return res.json({ hasProfile: false, month: ym, today });
  const data = await monthData([profile], ym);
  const settings = await getSettings();
  const pm = personMonth(profile, data, settings);
  const [leaves, lock] = await Promise.all([
    AttLeave.find({ profileId: profile._id, startDate: { $lte: R.monthEnd(ym) }, endDate: { $gte: R.monthStart(ym) } }).sort({ startDate: 1 }).lean(),
    lockOf(ym),
  ]);
  res.json({
    hasProfile: true, month: ym, today, locked: !!lock,
    profile: { name: profile.name, department: profile.department, employmentType: profile.employmentType, timeline: pm.timeline?.name || "" },
    cells: pm.cells.map((c) => ({ date: c.date, dow: R.dowOf(c.date), ...cellOut(c) })),
    holidays: data.holidays.list.filter((h) => R.holidayApplies(h, profile)).map(shapeHoliday),
    balance: R.balanceOf(pm.eligible, await usedAllowance(profile._id, ym)),
    totals: pm.totals, leaves: await shapeLeaves(leaves),
  });
}));

// ======================================================================================================================
// month close (Admin)
// ======================================================================================================================
async function monthRows(ym) {
  const profiles = await AttProfile.find(overlapFilter(ym)).sort({ department: 1, name: 1 }).lean();
  const data = await monthData(profiles, ym);
  const settings = await getSettings();
  return profiles.map((profile) => ({ profile, ...personMonth(profile, data, settings) }));
}

const salaryMap = async (ym) => new Map((await AttSalary.find({ month: ym }).lean()).map((x) => [sid(x.profileId), x.amount]));

router.get("/month", needAdmin, wrap(async (req, res) => {
  const ym = monthParam(req);
  const today = R.todayIST();
  const [rows, lock, salaries] = await Promise.all([monthRows(ym), lockOf(ym), salaryMap(ym)]);
  const out = rows.map(({ profile, summary: s, cells, eligible }) => ({
    profileId: sid(profile), name: profile.name, department: profile.department || "", employmentType: profile.employmentType, allowance: eligible,
    compOff: s.CO, salary: salaries.has(sid(profile)) ? salaries.get(sid(profile)) : null, ...R.pay(s, salaries.has(sid(profile)) ? salaries.get(sid(profile)) : null),
    present: s.G, half: s.H, short: s.I, extra: s.J, casual: s.K, emergency: s.L, absent: s.M, weeklyOff: s.N, holidays: s.O, worked: s.P, notEmployed: s.Q,
    leaveDays: s.S, deductible: s.U, payable: s.V, daysInMonth: s.F,
    unmarked: cells.filter((c) => c.code === "" && c.date <= today).length,
  }));
  res.json({
    month: ym, today, locked: !!lock, lock: lock ? { by: lock.lockedByName, at: lock.lockedAt } : null, canLock: ym <= R.monthOf(today),
    people: out.length, unmarked: out.reduce((n, r) => n + r.unmarked, 0), totalSalary: Math.round(out.reduce((n, r) => n + (r.final || 0), 0) * 100) / 100, rows: out,
  });
}));

// Type a person's monthly salary during Month Close (works on a locked month too: the salary comes after the lock). Empty clears it.
router.put("/month/salary", needAdmin, wrap(async (req, res) => {
  const { month, profileId } = req.body || {};
  if (!R.isMonth(month)) return err(res, 400, "Pick a month");
  if (!isId(profileId)) return err(res, 400, "Pick a person");
  const profile = await AttProfile.findById(profileId).lean();
  if (!profile) return err(res, 404, "Person not found");
  const raw = req.body?.salary;
  let amount = null;
  if (raw !== "" && raw !== null && raw !== undefined) {
    amount = Number(raw);
    if (!Number.isFinite(amount) || amount < 0 || amount > 10000000) return err(res, 400, "Type the monthly salary as a number, for example 27000");
    amount = Math.round(amount * 100) / 100;
  }
  if (amount === null) await AttSalary.deleteOne({ month, profileId });
  else await AttSalary.updateOne({ month, profileId }, { $set: { amount, updatedByName: req.user.name } }, { upsert: true });
  const pm = personMonth(profile, await monthData([profile], month), await getSettings());
  res.json({ ok: true, salary: amount, ...R.pay(pm.summary, amount) });
}));
// "Copy last month's salaries": fills only the people who have no salary typed for this month yet.
router.post("/month/salary/copy", needAdmin, wrap(async (req, res) => {
  const ym = req.body?.month;
  if (!R.isMonth(ym)) return err(res, 400, "Pick a month");
  const [prev, have, profiles] = await Promise.all([AttSalary.find({ month: R.addMonths(ym, -1) }).lean(), salaryMap(ym), AttProfile.find(overlapFilter(ym), "_id").lean()]);
  const inMonth = new Set(profiles.map(sid));
  const ops = prev.filter((x) => inMonth.has(sid(x.profileId)) && !have.has(sid(x.profileId))).map((x) => ({ updateOne: { filter: { month: ym, profileId: x.profileId }, update: { $set: { amount: x.amount, updatedByName: req.user.name } }, upsert: true } }));
  if (ops.length) await AttSalary.bulkWrite(ops);
  res.json({ ok: true, copied: ops.length });
}));
router.post("/month/lock", needAdmin, wrap(async (req, res) => {
  const ym = req.body?.month;
  if (!R.isMonth(ym)) return err(res, 400, "Pick a month");
  if (ym > R.monthOf(R.todayIST())) return err(res, 400, "A month can be locked once it has started");
  await AttLock.updateOne({ month: ym }, { $setOnInsert: { month: ym, lockedBy: req.user._id, lockedByName: req.user.name, lockedAt: new Date() } }, { upsert: true });
  res.json({ ok: true, month: ym, locked: true });
}));
router.post("/month/unlock", needAdmin, wrap(async (req, res) => {
  if (!R.isMonth(req.body?.month)) return err(res, 400, "Pick a month");
  await AttLock.deleteOne({ month: req.body.month });
  res.json({ ok: true, month: req.body.month, locked: false });
}));
router.get("/month/export", needAdmin, wrap(async (req, res) => {
  const ym = monthParam(req);
  const wb = await buildSalaryWorkbook({ month: ym, rows: await monthRows(ym), salaries: await salaryMap(ym) }); // typed salaries are pre-filled in the yellow column
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", `attachment; filename="${exportFileName(ym)}"`);
  res.setHeader("Access-Control-Expose-Headers", "Content-Disposition");
  await wb.xlsx.write(res);
  res.end();
}));

// Anything thrown above ends up here as a plain JSON error (the hub's own handler is for the older apps).
router.use((e, req, res, next) => { // eslint-disable-line no-unused-vars
  console.error("[attendance]", e);
  res.status(e.status || 500).json({ error: e.name === "ValidationError" || e.name === "CastError" ? e.message : "Something went wrong. Please try again." });
});

export default router;
