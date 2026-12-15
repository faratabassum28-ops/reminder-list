import express from "express";
import mongoose from "mongoose";
import User from "../../models/User.js";
import { Team } from "../team.js";
import { env } from "../env.js";
import { cleanFmsRole } from "../../utils/access.js";
import { getState as getSalesState } from "../salesDashboard/store.js";
import { Lead, LeadActivity, LeadBooking, LeadPayment, LeadSnapshot, getLeadsVersion } from "../models/Lead.js";
import { memo } from "../../utils/cache.js";
import { clearAuthCache } from "../../middleware/auth.js";
import * as S from "../utils/leadService.js";
import * as W from "../utils/waService.js";
import * as CP from "../utils/closerPerf.js";
import { runSync } from "../utils/sheetSync.js";
import { bookingStatus } from "../utils/bookingSync.js";
import { readFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";

const router = express.Router();
// Mounted in server.js behind requireAuth. Two levels: an ADMIN runs everything; a CALLER only
// reads their own leads / activity / reports and updates follow-ups on leads that are theirs.

router.use((req, _res, next) => { req.lu = Team.luOf(req.user); next(); }); // hub account -> role + caller name inside this app
const adminOnly = (req, res, next) => (req.lu.leadAdmin ? next() : res.status(403).json({ error: "Admins only" }));
const wrap = (f) => (req, res) =>
  f(req, res).catch((e) => res.status(e.status || 400).json({ error: e.code === 11000 ? "A lead with this phone number already exists" : e.message }));
const fail = (msg, status = 400) => Object.assign(new Error(msg), { status });
const loadLead = async (id) => {
  if (!mongoose.isValidObjectId(id)) throw fail("Lead not found", 404);
  const l = await Lead.findById(id);
  if (!l) throw fail("Lead not found", 404);
  return l;
};

// ---------- settings ----------
router.get("/config", wrap(async (req, res) => {
  const c = await S.getCfg();
  res.json(req.lu.leadAdmin
    ? { ...c, aisensy: W.aiCfg(c), lastSync: await S.lastSync(), bookingStatus: await bookingStatus(), integrations: { aisensyKey: W.keyIsSet(), aisensyProblems: W.problems(c), razorpaySignature: !!env.razorpaySecret(), razorpayUrlSecret: !!env.intakeSecret() } }
    : { statuses: c.statuses, plan: c.plan, attPlan: c.attPlan, workshops: c.workshops, wsDefault: c.wsDefault, waTemplate: c.waTemplate });
}));
router.put("/config", adminOnly, wrap(async (req, res) => {
  const b = req.body || {}, applyToExisting = b.applyToExisting !== false;
  delete b.lastSync; delete b.assignedWaiting; delete b.bookingStatus; delete b.applyToExisting; delete b.share; delete b.integrations; // the daily share has its own endpoint
  const prev = await S.getCfg(), next = { ...prev, ...b };
  next.plan = S.cleanPlan(next.plan, "Lead follow-ups");
  next.attPlan = S.cleanPlan(next.attPlan, "Attendee follow-ups");
  // working hours: a real start and a LATER end (e.g. 10:00 AM to 7:00 PM = "10:00" to "19:00")
  const tOk = (t) => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(t || ""));
  if (!tOk(next.workStart) || !tOk(next.workEnd)) throw fail("Working hours: choose a start and an end time");
  if (next.workEnd <= next.workStart) throw fail(`Working hours: the end (${next.workEnd}) must be later than the start (${next.workStart}). For 7 in the evening choose 7:00 PM.`);
  // "Sheet name = team member" for the revenue sheet's Closed By column (spelling differences, nicknames)
  next.closerAliases = Object.fromEntries(Object.entries(next.closerAliases && typeof next.closerAliases === "object" ? next.closerAliases : {})
    .map(([a, b]) => [String(a).trim().slice(0, 60), String(b).trim().slice(0, 60)]).filter(([a, b]) => a && b).slice(0, 100));
  next.assign = S.cleanAssign(next.assign);
  next.workshops = S.cleanWorkshops(next.workshops, next.attPlan.length);
  next.wsDefault = S.cleanWsDefault(next.wsDefault);
  next.wsDefault.fu = Math.min(next.wsDefault.fu, next.attPlan.length);
  delete next.autoAssign; // replaced by "Automatic assignment"
  next.aisensy = W.cleanAisensy({ ...W.aiCfg(prev), ...(b.aisensy || {}) });
  next.sheetUrl = String(next.sheetUrl || "").trim();
  if (next.sheetUrl && !/^https:\/\/script\.google(usercontent)?\.com\//.test(next.sheetUrl)) throw fail("The Google Script link should start with https://script.google.com/…");
  next.bookingUrl = String(next.bookingUrl || "").trim();
  if (next.bookingUrl && !/^https:\/\/script\.google(usercontent)?\.com\//.test(next.bookingUrl)) throw fail("The booking script link should start with https://script.google.com/…");
  // "only bookings made after this moment": set when the link is first saved, editable (e.g. to test with a booking from this morning)
  if (!next.bookingUrl) next.bookingFrom = "";
  else if (next.bookingFrom) { const d = new Date(next.bookingFrom); if (isNaN(d)) throw fail("“Import bookings made after” is not a valid date"); next.bookingFrom = d.toISOString(); }
  else next.bookingFrom = new Date().toISOString();
  if (!Array.isArray(next.statuses) || !next.statuses.length) throw fail("Add at least one call status");
  await S.setCfg(next);
  // somebody was just ticked / marked present: leads that were waiting with nobody to take them are handed out now
  const waiting = next.assign ? await S.assignUnassigned(next).catch(() => 0) : 0;
  // a follow-up was ADDED or REMOVED -> every existing lead follows the new plan (and so to Today / Delayed / Attendee Follow-ups)
  const wsKey = (c) => JSON.stringify([c.workshops || [], c.wsDefault || {}]);
  const changed = next.plan.length !== prev.plan.length || next.attPlan.length !== prev.attPlan.length || wsKey(next) !== wsKey(prev); // also when a workshop's days / follow-ups changed
  const added = changed && applyToExisting ? await S.addStepsToExistingLeads(await S.getCfg()) : null;
  res.json({ ...(await S.getCfg()), ...(waiting ? { assignedWaiting: waiting } : {}), ...(added ? { addedToLeads: added.leads, addedSteps: added.steps, removedSteps: added.removed } : {}) });
}));

// the chooser card on the Hub
router.get("/stats", wrap(async (req, res) => res.json(await S.stats(req.lu))));

// live race: calls done vs left today, per caller — visible to every signed-in person
// admin scorecard: tasks due / on time / late / missed per person for a date range (?from=YYYY-MM-DD&to=YYYY-MM-DD)
router.get("/performance", adminOnly, wrap(async (req, res) => res.json(await S.performance(String(req.query.from || ""), String(req.query.to || "")))));
// Team Hub: assignments + calls + on-time work per person, per day or per week (Tue → Mon), with the previous period alongside
router.get("/team-hub", adminOnly, wrap(async (req, res) => res.json(await S.teamHub(String(req.query.from || ""), String(req.query.to || ""), req.query.gran === "week" ? "week" : "day"))));
router.post("/clear-delayed", adminOnly, wrap(async (_req, res) => res.json(await S.clearDelayed())));
router.get("/progress", wrap(async (_req, res) => res.json(await S.progress())));
// "Share out again" in Settings -> Automatic assignment
router.get("/share", adminOnly, wrap(async (_req, res) => res.json(await S.getShare())));
router.put("/share", adminOnly, wrap(async (req, res) => res.json(await S.saveShare(req.body))));
router.post("/assign/spread-today", adminOnly, wrap(async (req, res) => res.json(await S.spreadToday(req.body?.names))));
router.post("/assign/reshare", adminOnly, wrap(async (req, res) => res.json(await S.reshare(String(req.body?.queue || "")))));

// ---------- intake sheet ----------
router.post("/sync", adminOnly, wrap(async (req, res) => { const r = await runSync({ name: req.user.name, email: req.user.email }); S.pushSoon(); res.json(r); }));
// the import history shown in Settings: when, who, how many leads
router.get("/import-log", adminOnly, wrap(async (_req, res) => res.json(await S.importLog(100))));
// the Google Apps Script to paste into the sheet (Extensions -> Apps Script), with this site's secret key filled in
router.get("/sheet-script", adminOnly, wrap(async (req, res) => {
  const c = await S.getCfg();
  if (!c.sheetToken) throw fail("Generate the secret key first, save settings, then copy the script");
  // the address the sheet pings when a row arrives: this very server (PUBLIC_URL / Render's own URL, else the address the browser used)
  const base = (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || `${(req.get("x-forwarded-proto") || req.protocol).split(",")[0]}://${req.get("x-forwarded-host") || req.get("host")}`).replace(/\/$/, "");
  const file = "../sheet/SalesSheet.gs";
  const code = (await readFile(new URL(file, import.meta.url), "utf8")).replace("__SECRET_KEY__", c.sheetToken).replace("__SYNC_URL__", `${base}/api/sales-fms/intake/sheet`);
  res.json({ code });
}));
router.post("/sheet-key", adminOnly, wrap(async (_req, res) => res.json({ token: randomBytes(18).toString("hex") })));
// "Test connection": read the sheet and say what was found, without importing anything
router.post("/sheet-test", adminOnly, wrap(async (req, res) => {
  const cfg = { ...(await S.getCfg()), ...(req.body || {}) };
  const rows = await S.readSheetRows(cfg), hi = rows.findIndex((r) => r.some((c) => /phone/i.test(String(c))));
  if (hi < 0) throw fail("Connected, but no header row with “Lead Phone” was found in the first tab");
  const H = rows[hi].map((h) => String(h).trim()), need = ["Timestamp", "Lead Name", "Lead Email", "Lead Phone", "Assigned To", "Workshop Name", "WhatsApp Link"];
  const missing = need.filter((n) => !H.some((h) => h.toLowerCase().includes(n.toLowerCase().replace("lead ", ""))));
  res.json({ ok: true, leadsInSheet: rows.slice(hi + 1).filter((r) => String(r.find((_, i) => /phone/i.test(H[i] || "")) ?? "").trim()).length, headers: H.filter(Boolean), missing });
}));

// "Test connection" for the bookings sheet: how many rows the script returns and which columns it found
router.post("/booking-test", adminOnly, wrap(async (req, res) => {
  const cfg = { ...(await S.getCfg()), ...(req.body || {}) };
  if (!cfg.bookingUrl || !cfg.sheetToken) throw fail("Paste the booking script link and generate the secret key first");
  const url = String(cfg.bookingUrl).trim();
  const r = await S.scriptCall({ ...cfg, sheetUrl: `${url}${url.includes("?") ? "&" : "?"}since=${Date.now() - 2 * 864e5}` });
  const rows = r.rows || [], H = (rows[0] || []).map((h) => String(h));
  const missing = ["Timestamp", "Name", "Phone", "Program", "Amount"].filter((n) => !H.some((h) => h.toLowerCase().includes(n.toLowerCase())));
  res.json({ ok: true, recent: Math.max(rows.length - 1, 0), headers: H, missing, tab: r.tab || "" });
}));

// ---------- leads ----------
// The full list is what every Lead FMS page shares, and it is re-requested on every open and every poll. The serialized
// response is kept for a few seconds per person (admins share one copy) and retired the moment anything in the leads
// collection changes, so people never wait on the same big query twice but never see stale data either.
router.get("/leads", wrap(async (req, res) => {
  const who = S.canSee(req.lu) ? "admin" : "u:" + S.leadCallerName(req.lu).toLowerCase();
  const body = await memo(`sd:leads:${getLeadsVersion()}:${who}`, 10_000, async () => JSON.stringify(await Lead.find(S.mineFilter(req.lu)).select("-trail").sort({ ts: -1 }).lean()));
  res.type("application/json").send(body);
}));

// one lead's whole story: how it came in, who it was assigned to, every call ever made
router.get("/leads/:id/history", wrap(async (req, res) => {
  const l = await loadLead(req.params.id);
  if (!S.canSee(req.lu) && !S.ownsLead(req.lu, l)) throw fail("Not your lead", 403);
  const calls = await LeadActivity.find({ key: l.key }).sort({ at: -1 }).limit(200).lean();
  res.json({ trail: l.trail || [], calls: calls.map((c) => ({ at: c.at, stage: c.stage, step: c.step, status: c.status, note: c.note, caller: c.caller, delayMs: c.delayMs })) });
}));

router.post("/leads", adminOnly, wrap(async (req, res) => {
  const c = await S.getCfg(), b = req.body || {}, phone = String(b.phone || "").replace(/\D/g, "");
  if (!phone || !b.name?.trim()) throw fail("Name and phone are required");
  const ts = new Date(), A = await S.assigner("new", c);
  // the same person can register again (same or another workshop): every registration is its own lead
  const before = await S.byPhoneAll(phone.slice(-10)), key = before.length ? `${phone}#${+ts}` : phone;
  // a returning person goes back to the closer who had them before, and only to that closer (an admin's own choice still wins)
  const regs = [...new Map([...before, ...(S.isEmail(b.email) ? await S.byEmailAll(b.email) : [])].map((x) => [String(x._id), x])).values()];
  const back = b.assignedTo ? "" : S.returningCloser(regs, await S.activeNameMap());
  const owner = b.assignedTo || back || A.pick(regs[0]?.assignedTo);
  const how = b.assignedTo ? "by " + req.user.name : back ? "returning lead — same closer as before" : "automatic";
  const story = [{ at: ts, type: "entered", text: "Lead added by " + req.user.name, by: req.user.name }];
  if (owner) story.push({ at: ts, type: "assign", text: `Assigned to ${owner} (${how})`, by: b.assignedTo ? req.user.name : "System" });
  if (before.length) story[0].text = `Registered again (registration #${before.length + 1}) — added by ${req.user.name}`;
  const lead = await Lead.create({ key, phone, name: b.name.trim(), email: b.email, city: b.city, profession: b.profession, level: b.level, workshop: S.cleanWorkshop(b.workshop), ts, assignedTo: owner, assignedBy: owner ? (b.assignedTo ? "manual" : back ? "returning" : "auto") : undefined, assignedAt: owner ? ts : undefined, locked: !!b.assignedTo || !!back, source: "manual", fus: S.planNew(ts, c), trail: story });
  await A.save();
  res.json(S.plain(lead));
}));

// Delete the selected leads (admin). Test entries, wrong numbers, duplicates…  Their call history goes with them.
// A lead whose row is still in the Google Sheet would simply be imported again, so — unless the admin unticks it —
// the matching sheet rows are removed too (only for phone numbers that no remaining lead uses).
// Assignment tracker (admin). Joins in the revenue each person closed (Sales Dashboard "Closed By") when the names match.
router.get("/assignments", adminOnly, wrap(async (req, res) => {
  const d = await S.assignments(String(req.query.from || ""), String(req.query.to || ""));
  const rows = getSalesState().rows.filter((r) => r.date >= d.from && r.date <= d.to);
  const by = new Map();
  for (const r of rows) {
    if (r.notTagged || !r.closedBy) continue;
    const k = r.closedBy.trim().toLowerCase(), x = by.get(k) || { enrollments: 0, programFee: 0, amountReceived: 0 };
    x.enrollments++; x.programFee += r.programFee || 0; x.amountReceived += r.amountReceived || 0; by.set(k, x);
  }
  let matched = 0;
  for (const r of d.rows) {
    const k = r.name.toLowerCase(), first = k.split(/\s+/)[0];
    const hit = by.get(k) || [...by.entries()].find(([c]) => c === first || c.split(/\s+/)[0] === first)?.[1] || null;
    r.closed = hit; if (hit) matched++;
  }
  res.json({ ...d, revenueMatched: matched });
}));

// Closer performance — visible to EVERY signed-in person (not only admins): per closer, how many leads were assigned, how many were
// reached, how many enrolled and how much money came in — for a week that runs Tuesday to Monday, day by day, plus the last weeks.
// Enrollments and money come from the Sales Dashboard sheet ("Closed By"). ?week=YYYY-MM-DD (any date inside the week / month; default = this one) &mode=week|month (month = calendar month, 1st to last day)
const cpCache = new Map();
router.get("/closer-performance", wrap(async (req, res) => {
  const week = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.week || "")) ? String(req.query.week) : "", mode = req.query.mode === "month" ? "month" : "week";
  const key = mode + ":" + (week || "now"), hit = cpCache.get(key);
  if (hit && Date.now() - hit.at < 20_000) return res.json(hit.v);
  const cfg = await S.getCfg(), users = await Team.active();
  const probe = CP.closerPerformance({ week, today: undefined, weeks: 6, mode }); // only to learn which days to load
  const lo = new Date(probe.weekStarts[0] + "T00:00:00+05:30"), hi = new Date(probe.to + "T23:59:59.999+05:30");
  const leads = await Lead.find({ assignedTo: { $nin: [null, ""] }, $or: [{ assignedAt: { $gte: lo, $lte: hi } }, { assignedAt: null, ts: { $gte: lo, $lte: hi } }] })
    .select("assignedTo assignedAt ts createdAt fus.status fus.actual").lean();
  const sales = getSalesState();
  const v = CP.closerPerformance({
    week, weeks: 6, mode, leads, revenue: sales.rows,
    people: users.map((u) => ({ name: S.leadCallerName(u), admin: u.role === "admin" })).filter((p) => p.name),
    notReached: [...new Set([...(cfg.retryStatuses || []), "Invalid", "Wrong number"])], aliases: cfg.closerAliases || {},
  });
  const out = { ...v, revenueReady: sales.rows.length > 0, revenueSync: sales.lastSync?.at || null };
  cpCache.set(key, { at: Date.now(), v: out });
  res.json(out);
}));

// One closer's numbers, line by line (everyone can open it — it is how the team cross-checks the table). Same period and same matching as the table.
// ?name=<closer> (or __other) &week=YYYY-MM-DD &mode=week|month. Phone numbers and e-mails are for admins only.
router.get("/closer-performance/detail", wrap(async (req, res) => {
  const week = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.week || "")) ? String(req.query.week) : "", mode = req.query.mode === "month" ? "month" : "week", name = String(req.query.name || "").slice(0, 80);
  if (!name) throw fail("Choose a closer");
  const cfg = await S.getCfg(), users = await Team.active();
  const probe = CP.closerPerformance({ week, weeks: 1, mode });
  const lo = new Date(probe.from + "T00:00:00+05:30"), hi = new Date(probe.to + "T23:59:59.999+05:30");
  const leads = await Lead.find({ assignedTo: { $nin: [null, ""] }, $or: [{ assignedAt: { $gte: lo, $lte: hi } }, { assignedAt: null, ts: { $gte: lo, $lte: hi } }] })
    .select("name phone assignedTo assignedAt ts createdAt workshop fus.status fus.actual").lean();
  const sales = getSalesState();
  const d = CP.closerDetail({
    name, week, mode, leads, revenue: sales.rows,
    people: users.map((u) => ({ name: S.leadCallerName(u), admin: u.role === "admin" })).filter((p) => p.name),
    notReached: [...new Set([...(cfg.retryStatuses || []), "Invalid", "Wrong number"])], aliases: cfg.closerAliases || {},
  });
  if (!req.lu.leadAdmin) { d.enrollments.forEach((e) => { e.email = ""; e.phone = ""; }); d.leads.forEach((l) => { l.phone = ""; }); }
  res.json({
    ...d, revenueSync: sales.lastSync?.at || null, revenueRows: sales.rows.length,
    // what the revenue sheet import leaves out on purpose — if the team's own count is higher, these are the first places to look
    excluded: sales.lastSync?.stats?.skipped || null, totalSheetRows: sales.lastSync?.stats?.totalRows ?? null,
  });
}));

router.post("/leads/bulk-delete", adminOnly, wrap(async (req, res) => {
  const ids = [...new Set((req.body?.ids || []).map(String))].filter((i) => mongoose.isValidObjectId(i));
  if (!ids.length) throw fail("Select at least one lead");
  if (ids.length > 2000) throw fail("Select at most 2000 leads at a time");
  const doomed = await Lead.find({ _id: { $in: ids } }).select("phone10 name key").lean();
  if (!doomed.length) throw fail("Those leads no longer exist");
  await Lead.deleteMany({ _id: { $in: ids } });
  await LeadActivity.deleteMany({ key: { $in: doomed.map((l) => l.key).filter(Boolean) } }); // their call history (and report counts) go too

  let sheet = { removed: 0, skipped: 0, error: null };
  const cfg = await S.getCfg();
  if (req.body?.alsoSheet !== false && cfg.sheetUrl && cfg.sheetToken) {
    const phones = [...new Set(doomed.map((l) => l.phone10).filter(Boolean))];
    const stillUsed = new Set((await Lead.find({ phone10: { $in: phones } }).select("phone10").lean()).map((l) => l.phone10));
    const free = phones.filter((p) => !stillUsed.has(p));
    sheet.skipped = phones.length - free.length; // another registration of the same person is still in the app
    if (free.length) {
      try { const r = await S.scriptCall(cfg, { deletes: free }); sheet.removed = r.deleted || 0; }
      catch (e) { sheet.error = e.message; }
    }
  }
  res.json({ ok: 1, count: doomed.length, sheet });
}));

router.post("/leads/bulk-assign", adminOnly, wrap(async (req, res) => {
  const ids = (req.body?.ids || []).filter((i) => mongoose.isValidObjectId(i));
  if (!ids.length) throw fail("Select at least one lead");
  const to = String(req.body.assignedTo || "");
  await Lead.updateMany({ _id: { $in: ids } }, { $set: { assignedTo: to, locked: true, assignedBy: "manual", assignedAt: new Date() }, $push: { trail: S.trailOp("assign", to ? `Assigned to ${to} (by ${req.user.name})` : `Unassigned (by ${req.user.name})`, req.user.name) } });
  res.json({ ok: 1, count: ids.length });
}));

// attendance (everyone, on their own leads) + assignment (admin)
router.patch("/leads/:id", wrap(async (req, res) => {
  const l = await loadLead(req.params.id);
  if (!S.ownsLead(req.lu, l)) throw fail("Not your lead", 403);
  const b = req.body || {}, cfg = await S.getCfg();
  for (const d of S.DAYS) if ("day" + d in b) {
    const was = !!l["day" + d], info = S.wsInfo(cfg, l.workshop);
    if (b["day" + d] && d > info.days) throw fail(`${l.workshop || "This lead's workshop"} runs ${info.days} day${info.days > 1 ? "s" : ""} — Day ${d} doesn't exist for it. Change the days in Settings → Workshops.`);
    l["day" + d] = !!b["day" + d];
    if (b["day" + d] && !l["d" + d + "Fus"].length) l["d" + d + "Fus"] = S.attFus(cfg, l.workshop);
    if (b["day" + d] && !was) { S.trail(l, "attendance", `Marked present on Day ${d}`, req.user.name); S.autoAssignDay(l, d, await S.assigner("d" + d, cfg)); }
    if (!b["day" + d] && was) S.trail(l, "attendance", `Day ${d} attendance removed`, req.user.name);
  }
  if (b.assignedTo !== undefined && req.lu.leadAdmin) {
    const to = String(b.assignedTo || "");
    if (to !== (l.assignedTo || "")) S.trail(l, "assign", to ? (l.assignedTo ? `Reassigned from ${l.assignedTo} to ${to}` : `Assigned to ${to}`) + ` (by ${req.user.name})` : `Unassigned (by ${req.user.name})`, req.user.name);
    l.assignedTo = to; l.locked = true; l.assignedBy = "manual"; l.assignedAt = new Date();
  }
  if (b.workshop !== undefined && req.lu.leadAdmin) {
    const w = S.cleanWorkshop(b.workshop);
    if (w !== (l.workshop || "")) { S.trail(l, "workshop", w ? `Workshop set to ${w} (by ${req.user.name})` : `Workshop cleared (by ${req.user.name})`, req.user.name); l.workshop = w; }
  }
  await l.save();
  S.bustProgress();
  res.json(S.plain(l));
}));

// update one follow-up: status, note, callback time (+ the automations)
router.patch("/leads/:id/fu/:n", wrap(async (req, res) => {
  const l = await loadLead(req.params.id);
  if (!S.ownsLead(req.lu, l)) throw fail("Not your lead", 403);
  const b = req.body || {}, set = S.ATTSETS.includes(b.set) ? b.set : "fus", arr = l[set], n = +req.params.n, f = arr[n - 1];
  if (!f) throw fail("No such follow-up");
  const cfg = await S.getCfg();
  if (b.status && !cfg.statuses.includes(b.status)) throw fail("Unknown status");
  // Call Later / Callback: the date AND time of the next call is compulsory (an unchanged, already saved time may stay)
  let when = null;
  if (S.needsWhen(b.status)) {
    when = b.callbackAt ? new Date(b.callbackAt) : null;
    if (!when || isNaN(when)) throw fail(`${b.status}: choose the date and time to call again`);
    if (when.getTime() < Date.now() - 5 * 60000 && !(f.callbackAt && +new Date(f.callbackAt) === +when)) throw fail(`${b.status}: the date and time must be in the future`);
  }
  // Level / Profession / City captured by the caller -> saved on the lead and written back to the Google Sheet
  let detailsChanged = false;
  for (const k of ["level", "profession", "city"]) {
    if (typeof b[k] !== "string") continue;
    const v = b[k].trim().slice(0, 80);
    if (v !== (l[k] || "")) { l[k] = v; detailsChanged = true; }
  }
  if (detailsChanged) { l.sheetDirty = true; S.trail(l, "details", `Details updated: ${["level", "profession", "city"].map((k) => l[k] && `${k[0].toUpperCase() + k.slice(1)} ${l[k]}`).filter(Boolean).join(" · ")}`, req.user.name); }
  if (set === "fus" && b.status === S.ENROLLED && l.callStatus !== S.ENROLLED) { l.callStatus = S.ENROLLED; l.sheetDirty = true; } // -> the sheet's Call Status column
  f.status = b.status || undefined;
  f.note = b.note || "";
  f.callbackAt = when || undefined;
  f.actual = b.status ? new Date() : undefined;
  const later = arr.slice(n), nx = arr[n], now = new Date();
  // AUTO-CLOSE: "Already enrolled", "Not interested" and "Wrong number" always end the CURRENT follow-up track (Lead FU1-3, or
  // Day 1 / Day 2 / Day 3 FU1-3) — the lead is closed, so no further FU of that same track is shown or called. The other tracks (the attendee FU1 / FU2 / FU3 of
  // Day 1 / 2 / 3) are separate arrays and are not touched: the lead still enters them as usual. If the caller later
  // corrects the status to something else, the closed steps re-open (the else-branch below).
  if (S.closesFollowUps(cfg, f.status)) later.forEach((x) => { if (!x.actual) x.skipped = true; x.fixed = false; });
  else {
    later.forEach((x) => { x.skipped = false; });
    if (when && nx && !nx.actual) {
      // CALL LATER: the next follow-up is moved to EXACTLY the date and time the caller chose — it appears then, not before.
      nx.planned = when; nx.fixed = true;
      let prev = +when; // the steps after it keep their order (each at least a day after the one before)
      for (const x of later.slice(1)) {
        if (x.actual) { prev = +new Date(x.actual); continue; }
        if (!x.fixed && +new Date(x.planned) <= prev) x.planned = S.adj(new Date(prev + 864e5), cfg);
        prev = +new Date(x.planned);
      }
    } else if (nx && !nx.actual) {
      if (nx.fixed) { // the caller changed Call Later to another status: the next call goes back to the normal plan
        const p = S.planFor(l.ts || now, cfg, set === "fus" ? cfg.plan : cfg.attPlan)[n]?.planned;
        nx.fixed = false; nx.planned = p && p > now ? p : S.adj(now, cfg);
      }
      if (cfg.retryStatuses.includes(f.status)) { // AUTO-RETRY
        const d = S.adj(new Date(Date.now() + cfg.retryHours * 36e5), cfg);
        if (d < nx.planned) nx.planned = d;
      }
    }
    // DAILY CAP: this person has already had DAILY_CAP calls today -> the next follow-up waits for the next working morning
    // (the one thing the cap never touches is a time the caller chose themselves)
    if (nx && !nx.actual && !nx.fixed && S.callsToday(l, now) >= S.DAILY_CAP && new Date(nx.planned) <= S.endOfDay(now)) nx.planned = S.nextWorkingStart(cfg, now);
  }
  l.markModified(set);
  await l.save();
  if (b.status) await S.logAct(l, n, f, req.user.email, set, cfg);
  S.bustProgress();
  // AiSensy: the first time one of the lead's own calls is saved with the trigger status chosen in Settings, WhatsApp the welcome message
  const ai = W.aiCfg(cfg), sendWelcome = set === "fus" && ai.enabled && ai.trigger === "status" && !!b.status && b.status === ai.triggerStatus && !l.waWelcomeAt;
  res.json(S.plain(l));
  if (detailsChanged) S.pushSoon(); // write to the Google Sheet in the background — never slows the caller down
  if (sendWelcome) W.welcomeSoon(l._id, { callerName: req.lu.leadAdmin ? l.assignedTo || S.leadCallerName(req.lu) : S.leadCallerName(req.lu), by: req.user.name });
}));

// Paste phone numbers and/or emails -> mark Day 1 / 2 / 3 attendees (+ their follow-ups).
//   workshop   which workshop the pasted people attended ("" = any: their newest registration is used). A person who registered
//              for several workshops is marked on the registration of THIS workshop.
//   dryRun     only count what would happen (matched / already marked / not found) — the "check" step before assigning
//   assign     { people: [{ name, share }] }: deal the matched attendees' follow-up calls to these people by the ratio
//              (without it, Settings -> Automatic assignment decides)
router.post("/attendance", adminOnly, wrap(async (req, res) => {
  const b = req.body || {}, d = S.DAYS.includes(+b.day) ? +b.day : 1, cfg = await S.getCfg();
  const want = S.cleanWorkshop(b.workshop).toLowerCase(), set = "d" + d + "Fus";

  // ---- COMMIT a chunk: leads that were found (ids) and/or people who are not in the system yet (create) ----
  if (!b.dryRun && (Array.isArray(b.ids) || Array.isArray(b.create))) {
    const ids = [...new Set((b.ids || []).map(String).filter((x) => mongoose.isValidObjectId(x)))].slice(0, 1000);
    const dealt = b.dealt && typeof b.dealt === "object" ? b.dealt : {};
    const leads = ids.length ? await Lead.find({ _id: { $in: ids } }) : [], A = await S.assigner("d" + d, cfg), given = {};
    let marked = 0, skipped = 0, created = 0;
    const apply = async (l, toRaw, how) => {
      if (d > S.wsInfo(cfg, l.workshop).days) { skipped++; return false; }
      if (!l["day" + d]) S.trail(l, "attendance", `Marked present on Day ${d}`, req.user.name);
      l["day" + d] = true;
      if (!(l[set] || []).length) l[set] = S.attFus(cfg, l.workshop);
      const to = String(toRaw || "").trim().slice(0, 80);
      if (to) {
        if (to.toLowerCase() !== (l[`d${d}Assigned`] || "").toLowerCase()) S.trail(l, "assign", `Day ${d} calls assigned to ${to} (shared by ratio when attendance was uploaded)`, req.user.name);
        l[`d${d}Assigned`] = to; l[`d${d}By`] = "paste"; given[to] = (given[to] || 0) + 1;
      } else if (b.keep) S.autoAssignDay(l, d, A); // "keep callers": only fill a caller where there is none yet, by Settings
      await l.save(); marked++;
      return true;
    };
    const one = (l) => apply(l, dealt[String(l._id)]);
    // saves run a few at a time: much faster than one by one, gentle enough for the database
    for (let i = 0; i < leads.length; i += 15) await Promise.all(leads.slice(i, i + 15).map(one));

    // people who were not registered: they become attendees of this workshop (Attendee follow-ups only — never Today's follow-ups)
    const make = async (p) => {
      const phone = String(p?.phone || "").replace(/\D/g, "").slice(-10), email = S.isEmail(p?.email || "") ? S.normEmail(p.email) : "";
      if (phone.length < 10 && !email) return;
      // it may have been added by an earlier batch / another admin a moment ago: then just mark that one
      const { byPhone, byEmail } = await S.regsForEntries([phone.length >= 10 ? phone : null, email || null].filter(Boolean));
      const hit = (phone.length >= 10 && byPhone.get(phone)?.[0]) || (email && byEmail.get(email)?.[0]);
      if (hit) { await apply(hit, p.to); return; }
      const ws = S.cleanWorkshop(b.workshop), ts = new Date(), to = String(p.to || "").trim().slice(0, 80);
      if (d > S.wsInfo(cfg, ws).days) { skipped++; return; }
      const name = String(p.name || "").replace(/\s+/g, " ").trim().slice(0, 80) || (email ? email.split("@")[0] : "Attendee " + phone.slice(-4));
      const l = new Lead({ key: phone.length >= 10 ? phone : "e:" + email, phone: phone.length >= 10 ? phone : "", email: email || undefined, name, workshop: ws, ts, source: "attendance", nameGuess: !String(p.name || "").trim() });
      S.trail(l, "entered", `Added from the Day ${d} attendance upload by ${req.user.name}`, req.user.name);
      if (to) { l.assignedTo = to; l.assignedBy = "manual"; l.assignedAt = ts; l.locked = true; }
      try {
        if (await apply(l, to)) created++;
      } catch (e) { if (e.code === 11000) skipped++; else throw e; }
    };
    const create = (Array.isArray(b.create) ? b.create : []).slice(0, 500);
    for (let i = 0; i < create.length; i += 10) await Promise.all(create.slice(i, i + 10).map(make));

    await A.save();
    S.bustProgress();
    return res.json({ marked, created, skipped, assigned: given, notFound: ids.length - leads.length });
  }

  // ---- CHECK / MARK a list of phones and emails ----
  const entries = [...new Set([...(b.entries || []), ...(b.phones || [])].map((x) => String(x).trim()).filter(Boolean))];
  if (entries.length > 5000 && !Array.isArray(b.ids)) throw fail("Send at most 5,000 numbers per request (the page does this for you)");
  const { byPhone, byEmail } = await S.regsForEntries(entries);
  const picked = [], missing = [], notInDays = [], seen = new Set();
  let other = 0, already = 0;
  const flags = [];
  for (const e of entries) {
    const n = e.replace(/\D/g, "").slice(-10);
    // an email is matched on the email; anything else on the phone number
    const regs = S.isEmail(e) ? byEmail.get(S.normEmail(e)) || [] : n.length >= 10 ? byPhone.get(n) || [] : [];
    if (!regs.length) { missing.push(e); continue; }
    let l = want ? regs.find((x) => (x.workshop || "").toLowerCase() === want) : null;
    const fallback = !!want && !l;
    l = l || regs[0];
    if (seen.has(String(l._id))) continue; // the same person pasted by phone and by email
    seen.add(String(l._id));
    const info = S.wsInfo(cfg, l.workshop);
    if (d > info.days) { notInDays.push(`${l.name} (${l.workshop || "no workshop"} runs ${info.days} day${info.days > 1 ? "s" : ""})`); continue; }
    if (fallback) other++;
    if (l["day" + d]) already++;
    picked.push(l);
    flags.push([String(l._id), (l["day" + d] ? 1 : 0) | (fallback ? 2 : 0) | ((l[set] || []).some((f) => f.actual) ? 4 : 0)]);
  }
  const summary = { total: picked.length, already, newly: picked.length - already, other, missing, notInDays };
  // flags: 1 = already marked, 2 = from another workshop than the one picked, 4 = calls already started (stays with that caller)
  if (b.dryRun) return res.json({ dryRun: true, ...summary, picked: flags });

  // old one-shot way (small pastes, API users): mark everything found right now
  const people = b.assign ? S.cleanDealPeople(b.assign.people) : [];
  if (b.assign && !people.length) throw fail("Tick at least one person to share the calls with — or choose “keep with each lead's own caller”");
  const dealable = people.length ? picked.filter((l) => !(l[set] || []).some((f) => f.actual)) : [];
  const deal = S.dealByRatio(dealable.length, people), dealtTo = new Map(dealable.map((l, i) => [String(l._id), deal[i]])), given = {};
  const A = await S.assigner("d" + d, cfg);
  for (const l of picked) {
    if (!l["day" + d]) S.trail(l, "attendance", `Marked present on Day ${d}`, req.user.name);
    l["day" + d] = true;
    if (!l[set].length) l[set] = S.attFus(cfg, l.workshop);
    const to = dealtTo.get(String(l._id));
    if (to) {
      if (to.toLowerCase() !== (l[`d${d}Assigned`] || "").toLowerCase()) S.trail(l, "assign", `Day ${d} calls assigned to ${to} (shared by ratio when attendance was pasted)`, req.user.name);
      l[`d${d}Assigned`] = to; l[`d${d}By`] = "paste"; given[to] = (given[to] || 0) + 1;
    } else if (!people.length) S.autoAssignDay(l, d, A);
    await l.save();
  }
  await A.save();
  S.bustProgress();
  res.json({ ...summary, marked: picked.length, assigned: given });
}));

// Read a Google Sheet (shared "Anyone with the link: Viewer") and send its rows back, so a list of thousands of attendees
// never has to be copied by hand. The page picks the phone / email columns out of the rows.
router.post("/attendance/sheet", adminOnly, wrap(async (req, res) => {
  const url = String(req.body?.url || "").trim();
  if (!/^https:\/\/docs\.google\.com\/spreadsheets\/d\/[\w-]+/.test(url)) throw fail("That does not look like a Google Sheet link. Open the sheet, click Share → copy link, and paste it here.");
  const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), 45_000);
  let txt, ok, status;
  try {
    const r = await fetch(S.csvUrl(url), { redirect: "follow", signal: ctrl.signal });
    ok = r.ok; status = r.status; txt = await r.text();
  } catch (e) {
    throw fail(e?.name === "AbortError" ? "Google took too long to answer. Try again, or download the sheet as CSV and upload the file." : "Could not reach Google Sheets. Try again, or download the sheet as CSV and upload the file.");
  } finally { clearTimeout(timer); }
  if (!ok || /^\s*<(!doctype|html)/i.test(txt)) throw fail(status === 404 ? "Sheet not found — check the link." : "Cannot read this sheet. Click Share → General access → “Anyone with the link” (Viewer), then try again. Or download it as CSV and upload the file.");
  const rows = S.parseCsv(txt);
  if (rows.length > 200000) throw fail("This sheet has more than 200,000 rows — split it in smaller sheets.");
  res.json({ rows });
}));

// ---------- history ----------
router.get("/activity", wrap(async (req, res) =>
  res.json(await LeadActivity.find(S.canSee(req.lu) ? {} : { caller: S.nameRe(req.lu) }).sort({ at: -1 }).limit(500).lean())));

// ---------- admin: daily board, nightly history, reports ----------
router.get("/today", adminOnly, wrap(async (_req, res) => res.json(await S.board())));
router.post("/snapshot", adminOnly, wrap(async (_req, res) => { await S.snapshot(); res.json({ ok: 1 }); }));
router.get("/daily", adminOnly, wrap(async (req, res) =>
  res.json(await LeadSnapshot.find().sort({ date: -1 }).limit(Math.min(+req.query.days || 30, 366)).lean())));
router.get("/reports", wrap(async (req, res) => res.json(await S.reports(req.lu, +req.query.months || 0))));

// ---------- Razorpay payments + AiSensy WhatsApp (admin) ----------
router.get("/payments", adminOnly, wrap(async (_req, res) => {
  const rows = await LeadPayment.find().sort({ paidAt: -1 }).limit(500).lean();
  res.json({ rows: rows.map(({ notes, ...r }) => r), total: rows.reduce((s, r) => s + (r.amount || 0), 0), noContact: rows.filter((r) => r.outcome === "no-contact").length });
}));
// "New Bookings": every booking from the New Order FMS sheet. Admins see all; a caller sees the bookings of the leads assigned to them.
router.get("/bookings", wrap(async (req, res) => {
  const filter = S.canSee(req.lu) ? {} : { leadKey: { $in: await Lead.find(S.mineFilter(req.lu)).distinct("key") } };
  const rows = await LeadBooking.find(filter).sort({ ts: -1 }).limit(1000).lean();
  res.json({ rows, total: rows.reduce((s, r) => s + (r.amount || 0), 0) });
}));
router.get("/wa-log", adminOnly, wrap(async (_req, res) => res.json(await W.waLog(100))));
// an admin re-sends the welcome message for one lead (also the way to retry a failed one)
router.post("/leads/:id/welcome-wa", adminOnly, wrap(async (req, res) => {
  const l = await loadLead(req.params.id);
  res.json(await W.sendWelcome(l._id, { callerName: l.assignedTo || S.leadCallerName(req.lu), by: req.user.name, force: true }));
}));
// "Send a test" in Settings: the real campaign, to any number
router.post("/aisensy/test", adminOnly, wrap(async (req, res) => res.json(await W.sendTest({ phone: req.body?.phone, name: req.body?.name || "Test", callerName: S.leadCallerName(req.lu), by: req.user.name }))));

// ---------- team (admin) ----------
// People and passwords live on the hub's Users page. Here an admin only sets, per person, the CALLER NAME leads are assigned to
// ("Assigned To" in the sheet; blank = the account name) and the role inside this app. Hub admins are always admins here.
const adminsLeft = async (id) => (await Team.otherActiveAdmins(id)) > 0;

router.get("/team", adminOnly, wrap(async (_req, res) => res.json(await Team.everyone())));
// caller names that leads are assigned to but that nobody can sign in as yet
router.get("/team/missing", adminOnly, wrap(async (_req, res) => {
  const have = new Set((await Team.active()).map((u) => S.leadCallerName(u).toLowerCase()));
  const rows = await Lead.aggregate([{ $project: { n: ["$assignedTo", "$d1Assigned", "$d2Assigned", "$d3Assigned"] } }, { $unwind: "$n" }, { $match: { n: { $nin: [null, ""] } } }, { $group: { _id: "$n", leads: { $sum: 1 } } }]);
  const by = new Map();
  for (const r of rows) { const k = String(r._id).trim().toLowerCase(); if (!k || have.has(k)) continue; const x = by.get(k) || { name: String(r._id).trim(), leads: 0 }; x.leads += r.leads; by.set(k, x); }
  res.json([...by.values()].sort((a, b) => b.leads - a.leads));
}));
router.get("/callers", adminOnly, wrap(async (_req, res) => res.json(await S.callerNames()))); // for the assign dropdowns

router.put("/team/:id", adminOnly, wrap(async (req, res) => {
  const row = (await Team.everyone()).find((u) => String(u._id) === String(req.params.id));
  if (!row) throw fail("That person doesn't have this app. Tick it for them on the hub's Users page first.", 404);
  const b = req.body || {}, set = {};
  if (b.leadName !== undefined) set[Team.nameField] = String(b.leadName).trim().slice(0, 60);
  if (b.role !== undefined && !row.hubAdmin) {
    const r = cleanFmsRole(b.role);
    if (!r) throw fail("Role must be admin or caller");
    if (row.role === "admin" && r === "caller" && !(await adminsLeft(row._id))) throw fail("Can't remove the last admin of this app");
    set[Team.roleField] = r;
  }
  if (Object.keys(set).length) { await User.updateOne({ _id: row._id }, { $set: set }); clearAuthCache(); }
  res.json((await Team.everyone()).find((u) => String(u._id) === String(row._id)));
}));
// Adding / removing people and resetting passwords happens on the hub's Users page.
const usersPage = (_req, res) => res.status(410).json({ error: "People are managed on the hub's Users page now (tick this app for them there)." });
router.post("/team", adminOnly, usersPage);
router.delete("/team/:id", adminOnly, usersPage);

export default router;
