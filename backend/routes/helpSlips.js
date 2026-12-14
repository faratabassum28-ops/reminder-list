import express from "express";
import mongoose from "mongoose";
import HelpSlip from "../models/HelpSlip.js";
import Doer from "../models/Doer.js";
import { reserveSeq } from "../models/WorkshopCounter.js";
import { getDoerMaps } from "../utils/lookups.js";
import { sendMail } from "../utils/mailer.js";
import { notifySlipSlack, postToSlipSlack } from "../utils/slipSlack.js";
import { runSlipReminders } from "../utils/slipReminders.js";

const router = express.Router();
// Mounted at /api/help-slips behind requireAuth + requireApp("helpslip") in server.js.
// Same rules as Help Tickets (routes/tickets.js), on its own collection + Slack channel.
//
// Who can see what:
//   member -> only slips RAISED TO their own Doer record (Inbox) or
//             SUBMITTED by it (Submitted by me). A slip raised to someone else never
//             appears for anyone but them, the submitter, and admins.
//   admin  -> everything, via box=all (the "All Help Slips" page).
// Members are matched to a Doer by email, same pairing Master and Help Tickets use.

const STATUSES = ["Open", "In Progress", "Resolved"];
// Optional "PC Accountable" — the same designated people as Help Tickets unless
// HELPSLIP_PC_NAMES (comma-separated first names) says otherwise.
const PC_NAMES = (process.env.HELPSLIP_PC_NAMES || process.env.TICKET_PC_NAMES || "Dolly,Paridhi,Megha")
  .split(",")
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);

const isValidId = (id) => mongoose.isValidObjectId(id);
const isAdmin = (req) => req.user?.role === "admin";
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const clean = (v, max) => String(v ?? "").trim().slice(0, max);

async function myDoer(req) {
  const { byEmail } = await getDoerMaps();
  return byEmail.get(String(req.user.email || "").toLowerCase()) || null;
}

const isPc = (doer) => PC_NAMES.includes(String(doer?.name || "").trim().split(/\s+/)[0].toLowerCase());

const slim = (d) => (d ? { _id: d._id, name: d.name, department: d.department } : null);

// Turn a stored slip into the API shape, resolving current doer info
// (falls back to the denormalized name if the doer no longer exists).
function shape(s, byId, viewerDoerId = null) {
  const pick = (id, fallbackName) => slim(byId.get(String(id))) || (fallbackName ? { _id: id, name: fallbackName, department: "" } : null);
  return {
    _id: s._id,
    slipNo: s.slipNo,
    query: s.query,
    solution1: s.solution1 || "",
    solution2: s.solution2 || "",
    solution3: s.solution3 || "",
    department: s.department || "",
    status: s.status,
    plannedResolution: s.plannedResolution,
    resolutionNote: s.resolutionNote,
    resolvedAt: s.resolvedAt,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
    submittedBy: pick(s.submittedBy, s.submittedByName),
    raisedTo: pick(s.raisedTo, s.raisedToName),
    pcAccountable: s.pcAccountable ? pick(s.pcAccountable, s.pcAccountableName) : null,
    lastUpdatedVia: s.lastUpdatedVia || "",
    // ONLY the person the slip is raised to may change its status.
    // (Admins can see and delete slips but cannot mark them.)
    canUpdate: Boolean(viewerDoerId && String(s.raisedTo) === String(viewerDoerId)),
  };
}

// ---------------------------------------------------------------- meta ---
// Everything the "New Help Slip" form needs: who I am as a doer, who I can
// raise to, and who can be named as PC Accountable.
router.get("/meta", async (req, res) => {
  try {
    const [me, doers] = await Promise.all([
      myDoer(req),
      Doer.find({ active: { $ne: false } }).select("name department").sort({ name: 1 }).lean(),
    ]);
    res.json({
      me: slim(me),
      doers: doers.map(slim),
      pcDoers: doers.filter(isPc).map(slim),
      canPickSubmitter: isAdmin(req),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// -------------------------------------------------------------- counts ---
// Polled by the sidebar badge. `inbox` = slips waiting on ME (not yet
// resolved). `open` (admin only) = every unresolved slip in the system.
router.get("/count", async (req, res) => {
  try {
    const me = await myDoer(req);
    const [inbox, open] = await Promise.all([
      me ? HelpSlip.countDocuments({ raisedTo: me._id, status: { $ne: "Resolved" } }) : 0,
      isAdmin(req) ? HelpSlip.countDocuments({ status: { $ne: "Resolved" } }) : 0,
    ]);
    res.json({ inbox, open });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ---------------------------------------------------------------- list ---
// box=inbox (default) | sent | all (admin only)
router.get("/", async (req, res) => {
  try {
    const box = ["inbox", "sent", "all"].includes(req.query.box) ? req.query.box : "inbox";
    if (box === "all" && !isAdmin(req)) return res.status(403).json({ error: "Admins only" });

    const page = Math.max(parseInt(req.query.page) || 1, 1);
    const limit = Math.min(Math.max(parseInt(req.query.limit) || 25, 1), 100);
    const q = (req.query.q || "").toString().trim();
    const status = STATUSES.includes(req.query.status) ? req.query.status : null;

    const match = {};
    const viewer = await myDoer(req);
    if (box !== "all") {
      // No Doer record linked to this account -> nothing is addressed to
      // (or from) them. Empty list, not an error.
      if (!viewer) return res.json({ rows: [], total: 0, page, limit, pages: 1, summary: { Open: 0, "In Progress": 0, Resolved: 0 } });
      match[box === "inbox" ? "raisedTo" : "submittedBy"] = viewer._id;
    }
    if (status) match.status = status;

    // Calendar filter: ?dateFrom=<ISO>&dateTo=<ISO> (from inclusive, to exclusive — same convention as
    // Master and Help Tickets). dateField picks which date it applies to: when the slip was filed, or
    // its planned resolution.
    const dateField = req.query.dateField === "plannedResolution" ? "plannedResolution" : "createdAt";
    const from = req.query.dateFrom ? new Date(String(req.query.dateFrom)) : null;
    const to = req.query.dateTo ? new Date(String(req.query.dateTo)) : null;
    if ((from && isNaN(from)) || (to && isNaN(to))) return res.status(400).json({ error: "Invalid date filter" });
    if (from || to) {
      match[dateField] = {};
      if (from) match[dateField].$gte = from;
      if (to) match[dateField].$lt = to;
    }

    if (q) {
      const re = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
      match.$or = [{ query: re }, { submittedByName: re }, { raisedToName: re }, { pcAccountableName: re }, { department: re }];
      const n = parseInt(q.replace(/^#/, ""), 10);
      if (!Number.isNaN(n)) match.$or.push({ slipNo: n });
    }

    // Status counts for the summary chips honour the box + search but not
    // the status filter itself, so the chips stay meaningful when one is on.
    const { status: _s, ...matchNoStatus } = match;

    const [rows, total, grouped, { byId }] = await Promise.all([
      HelpSlip.find(match).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      HelpSlip.countDocuments(match),
      HelpSlip.aggregate([{ $match: matchNoStatus }, { $group: { _id: "$status", n: { $sum: 1 } } }]),
      getDoerMaps(),
    ]);

    const summary = { Open: 0, "In Progress": 0, Resolved: 0 };
    grouped.forEach((g) => { summary[g._id] = g.n; });

    res.json({
      rows: rows.map((s) => shape(s, byId, viewer?._id)),
      total,
      page,
      limit,
      pages: Math.max(Math.ceil(total / limit), 1),
      summary,
    });
  } catch (err) {
    console.error("[help-slips/]", err);
    res.status(500).json({ error: err.message });
  }
});

// -------------------------------------------------------------- create ---
router.post("/", async (req, res) => {
  try {
    const { submittedBy, raisedTo, pcAccountable, query, solution1, solution2, solution3, plannedResolution } = req.body || {};
    const { byId } = await getDoerMaps();

    // Submitted By: a member can only submit as themselves; an admin picks.
    let submitter;
    if (isAdmin(req)) {
      if (!submittedBy || !isValidId(submittedBy)) return res.status(400).json({ error: "Choose who is submitting this Help Slip" });
      submitter = byId.get(String(submittedBy));
    } else {
      submitter = await myDoer(req);
      if (!submitter) return res.status(403).json({ error: "Your account isn't linked to a Doer, so you can't submit Help Slips. Ask an admin to add you to the Doer List with your login email." });
    }
    if (!submitter) return res.status(400).json({ error: "Submitted By doer not found" });

    if (!raisedTo || !isValidId(raisedTo)) return res.status(400).json({ error: "Choose who this Help Slip is raised to" });
    const assignee = byId.get(String(raisedTo));
    if (!assignee || assignee.active === false) return res.status(400).json({ error: "Raised To doer not found" });
    if (String(assignee._id) === String(submitter._id)) return res.status(400).json({ error: "You can't raise a Help Slip to yourself" });

    const text = String(query || "").trim();
    if (!text) return res.status(400).json({ error: "Please describe your query" });
    if (text.length > 4000) return res.status(400).json({ error: "Query is too long (4000 characters max)" });

    let pc = null;
    if (pcAccountable) {
      if (!isValidId(pcAccountable)) return res.status(400).json({ error: "Invalid PC Accountable" });
      pc = byId.get(String(pcAccountable));
      if (!pc || !isPc(pc)) return res.status(400).json({ error: "PC Accountable must be one of the designated people" });
    }

    let planned = null;
    if (plannedResolution) {
      planned = new Date(plannedResolution);
      if (Number.isNaN(planned.getTime())) return res.status(400).json({ error: "Planned resolution date/time is invalid" });
    }

    const slipNo = await reserveSeq("helpslip");
    const slip = await HelpSlip.create({
      slipNo,
      submittedBy: submitter._id,
      raisedTo: assignee._id,
      pcAccountable: pc?._id || null,
      submittedByName: submitter.name,
      raisedToName: assignee.name,
      pcAccountableName: pc?.name || "",
      department: submitter.department || "",
      createdBy: req.user._id,
      query: text,
      solution1: clean(solution1, 1000),
      solution2: clean(solution2, 1000),
      solution3: clean(solution3, 1000),
      plannedResolution: planned,
    });

    // Tell the person it was raised to by email — best effort only: if SMTP isn't set up
    // or Gmail is unreachable, the slip is still created and shows in their Inbox.
    if (assignee.email) {
      const sols = [slip.solution1, slip.solution2, slip.solution3];
      sendMail({
        to: assignee.email,
        subject: `Help Slip #${slipNo} from ${submitter.name}`,
        text:
          `${submitter.name} (${submitter.department || "—"}) raised a Help Slip to you.\n\n` +
          `Query: ${text}\n` +
          sols.map((v, i) => (v ? `${["1st", "2nd", "3rd"][i]} best solution: ${v}\n` : "")).join("") +
          (pc ? `PC accountable: ${pc.name}\n` : "") +
          (planned ? `Planned resolution: ${planned.toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}\n` : "") +
          `\nOpen the Help Slip app to respond.`,
        html:
          `<p><strong>${esc(submitter.name)}</strong> (${esc(submitter.department || "—")}) raised a Help Slip to you.</p>` +
          `<p><strong>Query:</strong><br>${esc(text).replace(/\n/g, "<br>")}</p>` +
          sols.map((v, i) => (v ? `<p><strong>${["1st", "2nd", "3rd"][i]} best solution:</strong> ${esc(v)}</p>` : "")).join("") +
          (pc ? `<p><strong>PC accountable:</strong> ${esc(pc.name)}</p>` : "") +
          (planned ? `<p><strong>Planned resolution:</strong> ${esc(planned.toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }))}</p>` : "") +
          `<p>Open the <em>Help Slip</em> app to respond.</p>`,
      }).catch((err) => console.warn("[help-slips] email failed:", err.message));
    }

    // Post the full slip to the #help-slip Slack channel — also best effort.
    notifySlipSlack({
      slip: slip.toObject(),
      raisedTo: { name: assignee.name, slackId: assignee.slackId },
      pc: pc ? { name: pc.name, slackId: pc.slackId } : null,
    });

    res.status(201).json(shape(slip.toObject(), byId, submitter._id));
  } catch (err) {
    console.error("[help-slips/create]", err);
    res.status(400).json({ error: err.message });
  }
});

// -------------------------------------------------------------- alerts ---
// In-app reminders for the signed-in person: their own unresolved slips
// that are overdue or due today/tomorrow (IST). Polled by the Help Slip app to
// show a banner + browser notification.
router.get("/alerts", async (req, res) => {
  try {
    const me = await myDoer(req);
    if (!me) return res.json({ overdue: [], dueTomorrow: [], dueToday: [] });
    const IST = 330 * 60 * 1000;
    const key = (d) => new Date(new Date(d).getTime() + IST).toISOString().slice(0, 10);
    const now = new Date();
    const todayKey = key(now);
    const tomorrowKey = key(new Date(now.getTime() + 86_400_000));
    const rows = await HelpSlip.find({
      raisedTo: me._id,
      status: { $ne: "Resolved" },
      plannedResolution: { $ne: null, $lt: new Date(now.getTime() + 3 * 86_400_000) },
    }).sort({ plannedResolution: 1 }).lean();
    const lite = (s) => ({ _id: s._id, slipNo: s.slipNo, query: s.query.slice(0, 120), submittedByName: s.submittedByName, plannedResolution: s.plannedResolution, status: s.status });
    const out = { overdue: [], dueToday: [], dueTomorrow: [] };
    for (const s of rows) {
      const pk = key(s.plannedResolution);
      if (new Date(s.plannedResolution) < now) out.overdue.push(lite(s));
      else if (pk === todayKey) out.dueToday.push(lite(s));
      else if (pk === tomorrowKey) out.dueTomorrow.push(lite(s));
    }
    res.json(out);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ------------------------------------------------------ run reminders ----
// Admin button / manual trigger: posts any due "tomorrow" and "overdue"
// reminders to Slack right now (still exactly-once per slip per day).
router.post("/reminders/run", async (req, res) => {
  if (!isAdmin(req)) return res.status(403).json({ error: "Admins only" });
  try {
    res.json(await runSlipReminders());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ------------------------------------------------------------- update ----
// Status / resolution note / planned date — ONLY by the person the slip is
// raised to. Not the submitter, not admins. (Same rule as the Slack buttons.)
router.patch("/:id", async (req, res) => {
  try {
    if (!isValidId(req.params.id)) return res.status(400).json({ error: "Invalid Help Slip ID" });
    const slip = await HelpSlip.findById(req.params.id);
    if (!slip) return res.status(404).json({ error: "Help Slip not found" });

    const me = await myDoer(req);
    const isAssignee = me && String(slip.raisedTo) === String(me._id);
    const isSubmitter = me && String(slip.submittedBy) === String(me._id);
    // Someone uninvolved (and not an admin) gets a 404 so existence isn't leaked.
    if (!isAdmin(req) && !isAssignee && !isSubmitter) return res.status(404).json({ error: "Help Slip not found" });
    if (!isAssignee) {
      return res.status(403).json({ error: `Only ${slip.raisedToName || "the person this Help Slip is raised to"} can update Help Slip #${slip.slipNo}` });
    }

    const { status, resolutionNote, plannedResolution } = req.body || {};
    const before = slip.status;
    if (status !== undefined) {
      if (!STATUSES.includes(status)) return res.status(400).json({ error: "Invalid status" });
      slip.status = status;
      slip.resolvedAt = status === "Resolved" ? new Date() : null;
    }
    if (resolutionNote !== undefined) slip.resolutionNote = String(resolutionNote || "").trim().slice(0, 2000);
    if (plannedResolution !== undefined) {
      if (plannedResolution === null || plannedResolution === "") slip.plannedResolution = null;
      else {
        const d = new Date(plannedResolution);
        if (Number.isNaN(d.getTime())) return res.status(400).json({ error: "Planned resolution date/time is invalid" });
        slip.plannedResolution = d;
      }
    }
    if (status !== undefined) slip.lastUpdatedVia = `Website (${me.name})`;
    await slip.save();

    // Let the Slack channel know too, so Slack and the website never disagree.
    if (status !== undefined && status !== before) {
      const icon = status === "Resolved" ? "✅" : status === "In Progress" ? "🔄" : "↩️";
      postToSlipSlack({ text: `${icon} Help Slip #${slip.slipNo} marked *${status}* by ${me.name} on the website.` });
    }

    const { byId } = await getDoerMaps();
    res.json(shape(slip.toObject(), byId, me._id));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// -------------------------------------------------------------- delete ---
// Admin: any slip. Submitter: only their own, and only while still Open
// (a "withdraw" — once someone has started on it, it stays on record).
router.delete("/:id", async (req, res) => {
  try {
    if (!isValidId(req.params.id)) return res.status(400).json({ error: "Invalid Help Slip ID" });
    const slip = await HelpSlip.findById(req.params.id);
    if (!slip) return res.status(404).json({ error: "Help Slip not found" });

    if (!isAdmin(req)) {
      const me = await myDoer(req);
      if (!me || String(slip.submittedBy) !== String(me._id)) return res.status(404).json({ error: "Help Slip not found" });
      if (slip.status !== "Open") return res.status(403).json({ error: "This Help Slip is already being worked on, so it can't be withdrawn" });
    }
    await slip.deleteOne();
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
