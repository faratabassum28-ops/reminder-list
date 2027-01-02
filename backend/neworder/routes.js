import express from "express";
import User from "../models/User.js";
import { appsOf } from "../utils/access.js";
import { NoRecord, NoConfig, NoSheetRow } from "./models.js";
import { PIPELINES, pipeline } from "./pipelines.js";
import { logStep, FlowError } from "./engine.js";
import { atTime } from "./rules.js";
import { getCfg, setCfg, addRecord, personOf, holidaySet } from "./service.js";
import { syncBookings, isScriptUrl } from "./sync.js";

const router = express.Router();
const isAdmin = (req) => req.user.role === "admin";
const wrap = (fn) => (req, res) => fn(req, res).catch((e) => {
  if (e.name === "VersionError") return res.status(409).json({ error: "Someone else changed this record. Refresh and try again." });
  const code = e.status || (e.name === "ValidationError" || e.name === "CastError" ? 400 : 500);
  if (code === 500) console.error("[neworder]", e);
  res.status(code).json({ error: code === 500 ? "Something went wrong" : e.message });
});
const adminOnly = (req, res, next) => (isAdmin(req) ? next() : res.status(403).json({ error: "Admins only" }));

// A step with doers picked can only be logged by them (or an admin). A step with none is open to everyone who has the app.
const doersOf = (cfg, pid, step) => cfg.doers?.[`${pid}:${step}`] || [];
const canLog = (req, cfg, rec) => isAdmin(req) || !doersOf(cfg, rec.pipeline, rec.step).length || doersOf(cfg, rec.pipeline, rec.step).includes(String(req.user._id));
const mineFilter = (req, cfg) => {
  if (isAdmin(req)) return {};
  const me = String(req.user._id);
  const no = Object.entries(cfg.doers || {}).filter(([, ids]) => ids.length && !ids.includes(me)).map(([k]) => { const [p, s] = k.split(":"); return { pipeline: p, step: s }; });
  return no.length ? { $nor: no } : {};
};

router.get("/meta", wrap(async (req, res) => {
  const [cfg, counts] = await Promise.all([
    getCfg(),
    NoRecord.aggregate([{ $match: { state: "open" } }, { $group: { _id: "$pipeline", open: { $sum: 1 }, due: { $sum: { $cond: [{ $lte: ["$due", new Date()] }, 1, 0] } } } }]),
  ]);
  res.json({ pipelines: PIPELINES, counts: Object.fromEntries(counts.map((c) => [c._id, { open: c.open, due: c.due }])), canLogSteps: Object.fromEntries(PIPELINES.flatMap((p) => p.steps.map((s) => [`${p.id}:${s.key}`, canLog(req, cfg, { pipeline: p.id, step: s.key })]))) });
}));

// view: today (due up to tonight, includes late ones) | late | open | closed
router.get("/records", wrap(async (req, res) => {
  const { pipeline: pid, view = "today", q = "", step } = req.query;
  const and = [];
  if (pid) and.push({ pipeline: String(pid) });
  if (step) and.push({ step: String(step) });
  const tonight = atTime(new Date(Date.now() + 864e5), 0);
  if (q) {
    const rx = new RegExp(String(q).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    and.push({ $or: [{ name: rx }, { email: rx }, { phone: rx }, { code: rx }] });
  } else if (view === "closed") and.push({ state: { $ne: "open" } });
  else {
    and.push({ state: "open" });
    if (view === "today") and.push({ due: { $lt: tonight } }, mineFilter(req, await getCfg()));
    if (view === "late") and.push({ due: { $lt: new Date() } });
  }
  const filter = and.length ? { $and: and } : {};
  const page = Math.max(1, parseInt(req.query.page, 10) || 1), size = 50;
  const [rows, total] = await Promise.all([
    NoRecord.find(filter).select("-log").sort(view === "closed" ? { closedAt: -1 } : { due: 1, ts: 1 }).skip((page - 1) * size).limit(size).lean(),
    NoRecord.countDocuments(filter),
  ]);
  res.json({ rows, total, page, pages: Math.max(1, Math.ceil(total / size)) });
}));

router.get("/records/:id", wrap(async (req, res) => {
  const rec = await NoRecord.findById(req.params.id).lean();
  if (!rec) throw new FlowError("Record not found", 404);
  // the same person in the other workflows
  const or = [rec.email && { email: rec.email }, rec.phone && { phone: rec.phone }].filter(Boolean);
  const related = or.length ? await NoRecord.find({ _id: { $ne: rec._id }, $or: or }).select("code pipeline state step").limit(20).lean() : [];
  res.json({ record: rec, related, canLog: canLog(req, await getCfg(), rec) });
}));

// The person's rows in the imported Google Sheet, from every tab.
router.get("/records/:id/sheet", wrap(async (req, res) => {
  const rec = await NoRecord.findById(req.params.id).lean();
  if (!rec) throw new FlowError("Record not found", 404);
  const phone = String(rec.phone || "").slice(-10);
  const or = [rec.email && { emails: rec.email }, phone.length === 10 && { phones: phone }].filter(Boolean);
  const rows = or.length ? await NoSheetRow.find({ $or: or }).sort({ tab: 1, row: 1 }).limit(300).lean() : [];
  const heads = {};
  for (const tab of new Set(rows.map((r) => r.tab))) {
    const top = await NoSheetRow.find({ tab, row: { $lte: 7 } }).sort({ row: 1 }).lean();
    heads[tab] = (top.find((r) => r.cells.includes("Timestamp")) || top[0])?.cells || [];
  }
  res.json(rows.map((r) => ({
    tab: r.tab, row: r.row,
    fields: r.cells.map((v, i) => [String(heads[r.tab][i] || `Column ${i + 1}`), v]).filter(([, v]) => v !== "" && v !== null && v !== false),
  })));
}));

router.post("/records", wrap(async (req, res) => {
  const b = req.body || {};
  if (!String(b.name || "").trim()) throw new FlowError("Name is required");
  if (String(b.phone || "").replace(/\D/g, "").length < 10) throw new FlowError("Enter a phone number with at least 10 digits");
  if (b.screenshot && !/^https?:\/\//i.test(b.screenshot)) throw new FlowError("The screenshot must be a web link");
  const anchor = b.anchor ? new Date(b.anchor) : undefined;
  if (b.pipeline === "batch" && (!anchor || Number.isNaN(+anchor))) throw new FlowError("Pick the date the student wants to join");
  const rec = await addRecord(String(b.pipeline), b, { anchor });
  res.status(201).json(rec);
}));

router.post("/records/:id/log", wrap(async (req, res) => {
  const doc = await NoRecord.findById(req.params.id);
  if (!doc) throw new FlowError("Record not found", 404);
  const cfg = await getCfg();
  if (!canLog(req, cfg, doc)) throw new FlowError("This step is assigned to someone else", 403);
  const { stepKey, status, next, note, checks } = req.body || {};
  if (!stepKey) throw new FlowError("stepKey is required");
  const out = logStep(doc.toObject(), { stepKey, status, next, note, checks, by: req.user.name, holidays: holidaySet(cfg) });
  const { moveTo, spawn, _id, __v, createdAt, updatedAt, ...changes } = out;
  doc.set(changes);
  await doc.save(); // optimisticConcurrency: a second click on the same record gets a 409
  const nextPipeline = moveTo || spawn;
  const created = nextPipeline
    ? await addRecord(nextPipeline, personOf(doc), { cfg, fromCode: doc.code, anchor: nextPipeline === "batch" ? new Date() : undefined, dedupeKey: `${nextPipeline}:from:${doc.code}` })
    : null;
  res.json({ record: doc, created });
}));

router.patch("/records/:id", wrap(async (req, res) => {
  const doc = await NoRecord.findById(req.params.id);
  if (!doc) throw new FlowError("Record not found", 404);
  const fields = isAdmin(req) ? ["name", "email", "phone", "program", "amount", "paidThrough", "screenshot", "notes"] : ["notes"];
  for (const f of fields) if (req.body?.[f] !== undefined) doc[f] = req.body[f];
  if (doc.screenshot && !/^https?:\/\//i.test(doc.screenshot)) throw new FlowError("The screenshot must be a web link");
  await doc.save();
  res.json(doc);
}));

// "Start due-payment follow-up / batch shifting ..." from an existing record
router.post("/records/:id/start", wrap(async (req, res) => {
  const src = await NoRecord.findById(req.params.id).lean();
  if (!src) throw new FlowError("Record not found", 404);
  const pid = String(req.body?.pipeline || "");
  if (!["due", "old", "batch"].includes(pid)) throw new FlowError("Unknown workflow");
  const anchor = req.body?.anchor ? new Date(req.body.anchor) : undefined;
  if (pid === "batch" && (!anchor || Number.isNaN(+anchor))) throw new FlowError("Pick the date the student wants to join");
  if (await NoRecord.exists({ pipeline: pid, state: "open", $or: [{ phone: src.phone }, ...(src.email ? [{ email: src.email }] : [])] })) throw new FlowError(`Already open in ${pipeline(pid).name}`, 409);
  res.status(201).json(await addRecord(pid, personOf(src), { anchor, fromCode: src.code }));
}));

router.delete("/records/:id", adminOnly, wrap(async (req, res) => {
  await NoRecord.findByIdAndDelete(req.params.id);
  res.json({ ok: true });
}));

// ---------- settings (admin) ----------
router.get("/settings", adminOnly, wrap(async (req, res) => {
  const [cfg, sync, users] = await Promise.all([getCfg(), NoConfig.findById("sync").lean(), User.find({ active: { $ne: false } }).select("name apps role").sort({ name: 1 }).lean()]);
  const { bookingKey, ...safe } = cfg;
  res.json({ ...safe, hasKey: !!bookingKey, sync: sync?.v || null, people: users.filter((u) => appsOf(u).includes("neworder")).map((u) => ({ id: String(u._id), name: u.name })) });
}));

router.put("/settings", adminOnly, wrap(async (req, res) => {
  const b = req.body || {}, patch = {};
  if (b.doers && typeof b.doers === "object") {
    const valid = new Set(PIPELINES.flatMap((p) => p.steps.map((s) => `${p.id}:${s.key}`)));
    patch.doers = Object.fromEntries(Object.entries(b.doers).filter(([k, v]) => valid.has(k) && Array.isArray(v)).map(([k, v]) => [k, v.map(String)]));
  }
  if (Array.isArray(b.holidays)) patch.holidays = [...new Set(b.holidays.filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)))].sort();
  if (b.bookingUrl !== undefined) {
    const url = String(b.bookingUrl).trim();
    if (url && !isScriptUrl(url)) throw new FlowError("Paste the Apps Script web app link (it starts with https://script.google.com/ and ends with /exec)");
    patch.bookingUrl = url;
  }
  if (b.bookingKey) patch.bookingKey = String(b.bookingKey).trim();
  if (b.bookingFrom !== undefined) {
    const d = b.bookingFrom ? new Date(b.bookingFrom) : null;
    if (d && Number.isNaN(+d)) throw new FlowError("Bookings-from date is not valid");
    patch.bookingFrom = d ? d.toISOString() : "";
  }
  if (b.autoAccountability !== undefined) patch.autoAccountability = !!b.autoAccountability;
  await setCfg(patch);
  res.json({ ok: true });
}));

router.post("/sync", adminOnly, wrap(async (req, res) => {
  try { res.json(await syncBookings()); } catch (e) { throw new FlowError(e.message, 502); }
}));

export default router;
