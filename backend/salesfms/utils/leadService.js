import cron from "node-cron";
import { Team } from "../team.js";
import { Lead, LeadActivity, LeadConfig, LeadImportLog, LeadSnapshot } from "../models/Lead.js";

// A caller is matched to leads by their caller name ("Assigned To" in the sheet); falls back to the account name.
export const leadCallerName = (user) => ((user && (user.leadName || user.name)) || "").trim();

// ---------------------------------------------------------------------------
// Time zone. The follow-up plan ("16:00", working hours, "today") is meant in India time, but
// a hosted server (Render etc.) runs in UTC — so every wall-clock calculation goes through
// these two helpers instead of the server's local time.
//   L(d) -> a Date whose getUTC*() fields read as India wall-clock time
//   U(l) -> back to the real instant
// ---------------------------------------------------------------------------
const TZ_MIN = Number(process.env.TZ_OFFSET_MIN ?? 330);
const OFF = TZ_MIN * 60000;
export const L = (d) => new Date(new Date(d).getTime() + OFF);
export const U = (l) => new Date(l.getTime() - OFF);
export const startOfDay = (d = new Date()) => { const l = L(d); l.setUTCHours(0, 0, 0, 0); return U(l); };
export const endOfDay = (d = new Date()) => new Date(+startOfDay(d) + 864e5 - 1);
const dateKey = (d) => L(d).toISOString().slice(0, 10);
const monthKey = (d) => L(d).toISOString().slice(0, 7);

// ---------------------------------------------------------------------------
// Call statuses the app itself relies on
// ---------------------------------------------------------------------------
export const ENROLLED = "Already enrolled"; // used to be called "Connected"
export const LEGACY_STATUS = { Connected: ENROLLED, Callback: "Call Later" }; // old name -> new name (saved settings, old calls). "Callback" and "Call Later" meant the same, so only Call Later is kept
export const CALL_LATER = ["Call Later", "Callback"]; // the person asked for another call: a date AND time is compulsory
export const ALWAYS_CLOSE = ["Not interested", "Wrong number"]; // these two always close the lead, whatever Settings says
export const needsWhen = (s) => CALL_LATER.includes(s);
// does saving a call with this status cancel the follow-ups that come after it?
export const closesFollowUps = (cfg, s) => s === ENROLLED || ALWAYS_CLOSE.includes(s) || (cfg?.closeStatuses || []).includes(s);

// ---------------------------------------------------------------------------
// Settings (one document)
// ---------------------------------------------------------------------------
export const DEF = {
  intakeSheet: "", // legacy: public CSV link of the sheet (read-only)
  bookingUrl: "", bookingFrom: "", // "New Order FMS" Apps Script link + the moment it was connected: only bookings made AFTER it become leads in FU1
  sheetUrl: "", sheetToken: "", // Google Apps Script web-app link + secret: reads the private sheet AND writes Level / Profession / City back
  workStart: "09:30", workEnd: "19:00", skipSunday: true, // 09:30 – 19:00, 24-hour clock (the end must be later than the start)
  closerAliases: {}, // revenue sheet "Closed By" spelling -> team member name, e.g. { "faraz": "Fara" }
  plan: [{ days: 0, time: "16:00" }, { days: 1, time: "11:00" }, { days: 2, time: "11:00" }],
  statuses: ["Already enrolled", "DNP", "Out of service", "Invalid", "Call Later", "Not interested", "Wrong number"],
  attPlan: [{ days: 0, time: "16:00" }, { days: 1, time: "11:00" }], // attendee follow-ups after each workshop day (Day 1 / 2 / 3)
  // Settings -> Workshops: how many days each workshop runs (1 / 2 / 3) and how many follow-ups follow each day (0 = automatic:
  // 1 for a 1-day workshop, the whole attendee plan otherwise). wsDefault applies to workshops that are not listed.
  workshops: [], // [{ name, days, fu }]
  wsDefault: { days: 2, fu: 0 },
  closeStatuses: ["Not interested", "Wrong number"], // automation: remaining follow-ups auto-closed
  escalateHours: 4, // automation: overdue this long -> flagged to admin
  waTemplate: "Hi {name}, this is {caller} from My Soul School. Following up on your invitation 🙏",
  // AiSensy: the automatic "we just connected" WhatsApp (the API key is the AISENSY_API_KEY environment variable, never stored here)
  aisensy: { enabled: false, campaignName: "", triggerStatus: "Already enrolled", startText: "", communityLink: "", onlyPaid: false },
  // Automatic assignment (Settings -> Automatic assignment). One block per "column":
  //   new = new leads (Lead Qualification), d1 / d2 = the calls after Day 1 / Day 2.
  // mode: "off" | "manual" | "auto". people: [{ name, on, share, present }]
  // Daily auto-share (Settings -> Share today's calls equally): auto on/off, the time, who is in the team, who is off today.
  share: { auto: false, time: "09:00", people: null, off: [], offDate: "", lastRun: "", lastResult: null },
  assign: {
    keepSame: true, // Day 1 / Day 2 calls stay with the lead's own caller when that caller is ticked there too
    queues: { new: { mode: "auto", people: [] }, d1: { mode: "off", people: [] }, d2: { mode: "off", people: [] }, d3: { mode: "off", people: [] } },
  },
};
export const getCfg = async () => {
  const saved = (await LeadConfig.findById("main").lean())?.v || {}, cfg = { ...DEF, ...saved };
  // settings saved before "Automatic assignment" existed: keep what the old checkbox said
  if (!saved.assign) cfg.assign = { ...DEF.assign, queues: { ...DEF.assign.queues, new: { mode: saved.autoAssign === false ? "manual" : "auto", people: [] } } };
  delete cfg.autoAssign;
  // "Connected" was renamed "Already enrolled": settings saved before the rename keep working
  const rename = (a) => (Array.isArray(a) ? [...new Set(a.map((x) => LEGACY_STATUS[x] || x))] : a);
  cfg.statuses = rename(cfg.statuses);
  delete cfg.retryStatuses; delete cfg.retryHours; // the follow-ups ARE the retries: no separate auto-retry any more
  // Not interested and Wrong number ALWAYS close the lead (no next follow-up), even if someone removed them from the Settings list
  cfg.closeStatuses = [...new Set([...rename(cfg.closeStatuses || []), ...ALWAYS_CLOSE])];
  if (cfg.aisensy?.triggerStatus && LEGACY_STATUS[cfg.aisensy.triggerStatus]) cfg.aisensy = { ...cfg.aisensy, triggerStatus: LEGACY_STATUS[cfg.aisensy.triggerStatus] };
  return cfg;
};
export const setCfg = (v) => LeadConfig.findByIdAndUpdate("main", { v }, { upsert: true });

// ---------------------------------------------------------------------------
// Who sees what
// ---------------------------------------------------------------------------
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export const nameRe = (user) => new RegExp("^" + esc(leadCallerName(user) || "~") + "$", "i");
// a caller sees a lead if they own its lead-qualification, Day 1 or Day 2 follow-ups
// Sales FMS is open to every signed-in team member: everyone can SEE all leads (with phone numbers), history, activity and
// bookings. Each caller's WORK lists (Today / Delayed) still show only their own calls, and only the lead's owner (or an admin)
// can change a lead. Set SALES_SEE_ALL=0 in the environment to go back to "callers see only their own leads".
export const SEE_ALL = process.env.SALES_SEE_ALL !== "0";
export const mineFilter = (user) => {
  if (user.leadAdmin || SEE_ALL) return {};
  const re = nameRe(user);
  return { $or: [{ assignedTo: re }, { d1Assigned: re }, { d2Assigned: re }, { d3Assigned: re }] };
};
export const canSee = (user) => user.leadAdmin || SEE_ALL;
export const ownsLead = (user, l) =>
  user.leadAdmin || [l.assignedTo, l.d1Assigned, l.d2Assigned, l.d3Assigned].some((x) => (x || "").toLowerCase() === leadCallerName(user).toLowerCase());

// ---------------------------------------------------------------------------
// Lead story (shown in the lead drawer) + small cleaners
// ---------------------------------------------------------------------------
export const cleanWorkshop = (s) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
export const trail = (l, type, text, by = "System") => {
  l.trail = [...(l.trail || []).map((t) => (t.toObject ? t.toObject() : t)), { at: new Date(), type, text, by }].slice(-100);
};
export const trailOp = (type, text, by = "System") => ({ $each: [{ at: new Date(), type, text, by }], $slice: -100 });
export const plain = (l) => { const o = l.toObject ? l.toObject() : { ...l }; delete o.trail; return o; };

// One person can register again and again (every registration is its own lead), so a phone / email can match SEVERAL leads.
// byPhone / byEmail give the newest registration; byPhoneAll / byEmailAll give them all (newest first).
const phoneQ = (n) => ({ $or: [{ phone10: n }, { key: n }, { key: "91" + n }, { key: new RegExp("^(91)?" + n + "#") }] });
export const byPhone = (n) => Lead.findOne(phoneQ(n)).sort({ ts: -1 });
export const byPhoneAll = (n) => Lead.find(phoneQ(n)).sort({ ts: -1 });
export const normEmail = (e) => String(e || "").trim().toLowerCase();
export const isEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normEmail(e));
export const byEmail = (e) => Lead.findOne({ emailKey: normEmail(e) }).sort({ ts: -1 });
export const byEmailAll = (e) => Lead.find({ emailKey: normEmail(e) }).sort({ ts: -1 });

// Bulk lookup for the attendance upload: ONE query for every phone / email in a chunk instead of one query per person.
// Returns { byPhone: Map(last10 -> [leads newest first]), byEmail: Map(email -> [leads newest first]) }
export async function regsForEntries(entries) {
  const phones = new Set(), emails = new Set();
  for (const e of entries) {
    if (isEmail(e)) emails.add(normEmail(e));
    else { const n = String(e).replace(/\D/g, "").slice(-10); if (n.length >= 10) phones.add(n); }
  }
  const or = [];
  if (phones.size) {
    const list = [...phones];
    or.push({ phone10: { $in: list } }, { key: { $in: [...list, ...list.map((n) => "91" + n)] } });
  }
  if (emails.size) or.push({ emailKey: { $in: [...emails] } });
  const byPhone = new Map(), byEmail = new Map();
  if (!or.length) return { byPhone, byEmail };
  const leads = await Lead.find({ $or: or }).sort({ ts: -1 });
  const add = (m, k, l) => { if (!k) return; const a = m.get(k); if (!a) m.set(k, [l]); else if (!a.includes(l)) a.push(l); };
  for (const l of leads) {
    const k10 = String(l.phone10 || l.phone || "").replace(/\D/g, "").slice(-10);
    add(byPhone, k10, l);
    // old rows whose phone10 is not filled in yet: their key still carries the number
    const kk = String(l.key || "").split("#")[0].replace(/\D/g, "").slice(-10);
    if (kk !== k10) add(byPhone, kk, l);
    add(byEmail, l.emailKey, l);
  }
  return { byPhone, byEmail };
}

// older leads were saved before emailKey existed — fill it in once (cheap no-op afterwards)
// (new leads always get it from the save hook, so once per server start is enough — not on every 1-minute import)
let emailKeysDone = false;
export async function backfillEmailKeys() {
  if (emailKeysDone) return;
  emailKeysDone = true;
  try { await Lead.updateMany({ emailKey: { $exists: false }, email: { $exists: true, $nin: ["", null] } }, [{ $set: { emailKey: { $toLower: { $trim: { input: "$email" } } } } }]); }
  catch (e) { console.error("[leads] email-key backfill skipped:", e.message); }
}

// ---------------------------------------------------------------------------
// Scheduling
// ---------------------------------------------------------------------------
const hm = (t) => t.split(":").map(Number);
const validT = (t) => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(t || ""));
const mins = (t) => { const [h, m] = hm(t); return h * 60 + m; };
// Working hours (24-hour clock) must start before they end ("09:30" to "19:00"). A saved window that does not (e.g. "09:30" to "07:00" — 7 AM typed
// instead of 19:00) used to push every call to the next day, so it is repaired to the default here and refused in Settings.
export const DEFAULT_HOURS = { workStart: "09:30", workEnd: "19:00" };
export function hoursOf(cfg) {
  const s = cfg?.workStart, e = cfg?.workEnd;
  return validT(s) && validT(e) && mins(e) > mins(s) ? { workStart: s, workEnd: e } : DEFAULT_HOURS;
}
// Pull a time into working hours (before start -> start, after end -> next day's start) and skip Sundays.
export function adj(d, cfg) {
  const w = hoursOf(cfg), l = L(d), [sh, sm] = hm(w.workStart), [eh, em] = hm(w.workEnd), m = l.getUTCHours() * 60 + l.getUTCMinutes();
  if (m > eh * 60 + em) { l.setUTCDate(l.getUTCDate() + 1); l.setUTCHours(sh, sm, 0, 0); }
  else if (m < sh * 60 + sm) l.setUTCHours(sh, sm, 0, 0);
  if (cfg.skipSunday && l.getUTCDay() === 0) l.setUTCDate(l.getUTCDate() + 1);
  return U(l);
}
// The moment a call is really DUE: its planned time pulled into working hours. A lead that arrives at 06:03 is planned for 06:03,
// but nobody works then — the call is due when the day opens (09:30), so a call made at 09:20 / 09:42 is on time, never "3h 49m late".
// A time the caller chose themselves (Call Later -> fixed) is exact and is never moved.
export const dueAt = (f, cfg) => (f.fixed ? new Date(f.planned) : adj(new Date(f.planned), cfg));
// ONE rule for "overdue" everywhere (Today list, Planner, Board, Team, Scores): a call is overdue only once its due time
// (inside working hours, 09:30 – 19:00) + the grace has passed and it is still not done. Never before its time.
export const GRACE_MS = Number(process.env.PERF_GRACE_MIN ?? 0) * 60000 + 59999; // the due minute itself is still on time
// The moment a call turns overdue: its due time + the grace, but never later than the closing time of that working day — so
// whatever is still open when the day ends (19:00) shows as overdue.
export function overdueAfter(due, cfg) {
  const l = L(new Date(due)), [eh, em] = hm(hoursOf(cfg).workEnd);
  l.setUTCHours(eh, em, 0, 0);
  return Math.min(+due + GRACE_MS, Math.max(+due, +U(l)));
}
export const isOverdue = (f, cfg, now = new Date()) => !f.actual && !f.skipped && !!f.planned && overdueAfter(dueAt(f, cfg), cfg) < +now;
// A follow-up is due at the time set in Settings. If that time has already passed when it is planned, it moves to the next day.
export function slotAt(ts, cfg, days, time) {
  const from = new Date(ts), l = L(from), [h, m] = hm(time);
  l.setUTCDate(l.getUTCDate() + (+days || 0));
  l.setUTCHours(h, m, 0, 0);
  if (U(l) < from) l.setUTCDate(l.getUTCDate() + 1);
  return adj(U(l), cfg);
}
export const planFor = (ts, cfg, plan = cfg.plan) => {
  let prev = null;
  return plan.map((p, i) => {
    let at = slotAt(ts, cfg, p.days, p.time);
    if (prev && +p.days > +plan[i - 1].days && at <= prev) at = adj(new Date(+prev + 864e5), cfg);
    prev = at;
    return { planned: at };
  });
};
// One time: move existing follow-ups to their Settings time, so a call made before it is no longer shown as delayed.
// Times a caller chose (Call Later / Callback) are left alone.
export async function slotTimesOnce() {
  const saved = (await LeadConfig.findById("main").lean())?.v || {};
  if (saved.slotV1) return;
  const cfg = await getCfg(), ops = [];
  let n = 0;
  for await (const l of Lead.find({}, "fus d1Fus d2Fus d3Fus").lean().cursor()) {
    const $set = {};
    for (const set of ["fus", "d1Fus", "d2Fus", "d3Fus"]) {
      const plan = set === "fus" ? cfg.plan : cfg.attPlan;
      (l[set] || []).forEach((f, i, arr) => {
        if (!f.planned || f.fixed || !plan?.[i] || (i && arr[i - 1].callbackAt)) return;
        const at = slotAt(f.planned, cfg, 0, plan[i].time);
        if (+at !== +new Date(f.planned)) { $set[`${set}.${i}.planned`] = at; n++; }
      });
    }
    if (Object.keys($set).length) ops.push({ updateOne: { filter: { _id: l._id }, update: { $set } } });
    if (ops.length >= 500) await Lead.bulkWrite(ops.splice(0));
  }
  if (ops.length) await Lead.bulkWrite(ops);
  await LeadConfig.findByIdAndUpdate("main", { $set: { "v.slotV1": new Date() } }, { upsert: true });
  console.log(`[leads] follow-up times moved to the Settings time: ${n}`);
}
// ---------------------------------------------------------------------------
// One person is called at most DAILY_CAP times a day. After that, the lead's next follow-up waits for the next working
// morning — so a lead is never chased 3-4 times in one day (DNP retries, overdue chains, callbacks piling up).
// A call the caller scheduled themselves (Call Later -> "fixed") is the one exception: it always shows at its exact time.
// ---------------------------------------------------------------------------
export const DAILY_CAP = Math.max(1, Number(process.env.SALES_DAILY_FU_CAP) || 2);
export const callsToday = (l, now = new Date()) => {
  const sod = startOfDay(now);
  return ["fus", "d1Fus", "d2Fus", "d3Fus"].reduce((s, k) => s + (l[k] || []).filter((x) => x.actual && new Date(x.actual) >= sod).length, 0);
};
// the start of the next working day (tomorrow's opening time; Sundays skipped when Settings say so)
export function nextWorkingStart(cfg, now = new Date()) {
  const l = L(now), [sh, sm] = hm(hoursOf(cfg).workStart);
  l.setUTCDate(l.getUTCDate() + 1); l.setUTCHours(sh, sm, 0, 0);
  if (cfg.skipSunday && l.getUTCDay() === 0) l.setUTCDate(l.getUTCDate() + 1);
  return U(l);
}
// statuses that mean "the person was not reached" (used by Closer Performance) — fixed list, not a Settings option
export const NOT_REACHED = ["DNP", "Out of service", "Invalid", "Wrong number"];
export const DAYS = [1, 2, 3];
export const ATTSETS = DAYS.map((d) => `d${d}Fus`); // d1Fus / d2Fus / d3Fus
export const ALLSETS = ["fus", ...ATTSETS];
export const ownerField = (set) => (set === "fus" ? "assignedTo" : `d${set[1]}Assigned`);
export const setOwner = (l, set) => (set === "fus" ? "" : l[ownerField(set)] || "");
// Settings -> Workshops: days (1-3) and attendee follow-ups per day for a workshop (matched by name, any capitalisation).
export function wsInfo(cfg, name) {
  const key = cleanWorkshop(name).toLowerCase(), hit = key && (cfg.workshops || []).find((w) => String(w.name || "").toLowerCase() === key);
  const base = { ...DEF.wsDefault, ...(cfg.wsDefault || {}) }, days = Math.min(3, Math.max(1, Math.floor(Number(hit?.days ?? base.days)) || 2));
  const want = Math.floor(Number(hit ? hit.fu : base.fu)) || 0, max = cfg.attPlan?.length || 1;
  return { days, fu: Math.min(max, Math.max(1, want || (days === 1 ? 1 : max))), listed: !!hit };
}
// the follow-ups a new attendee gets: the attendee plan, cut to what this workshop needs (1 for a 1-day workshop)
export const attFus = (cfg, workshop) => planFor(new Date(), cfg, cfg.attPlan).slice(0, wsInfo(cfg, workshop).fu);
export function cleanWorkshops(list, attLen = MAX_FU) {
  const seen = new Set();
  return (Array.isArray(list) ? list : []).flatMap((w) => {
    const name = cleanWorkshop(w?.name), low = name.toLowerCase();
    if (!name || seen.has(low)) return [];
    seen.add(low);
    const days = Math.floor(Number(w.days)), fu = Math.floor(Number(w.fu)) || 0;
    return [{ name, days: days >= 1 && days <= 3 ? days : 2, fu: Math.min(attLen, Math.max(0, fu)) }];
  });
}
export function cleanWsDefault(d) {
  const days = Math.floor(Number(d?.days)), fu = Math.floor(Number(d?.fu)) || 0;
  return { days: days >= 1 && days <= 3 ? days : 2, fu: Math.max(0, fu) };
}

// Follow-ups of a new lead are due at the Settings times, counted from when it arrived (a row older than 7 days: from its own timestamp).
export function planNew(ts, cfg, now = new Date()) {
  return planFor(ts && now - new Date(ts) > 7 * 864e5 ? ts : now, cfg);
}

// ---------------------------------------------------------------------------
// Follow-up plans can hold up to MAX_FU steps. When admins ADD a step in Settings, every existing lead
// that still follows the plan gets that step too (so Today / Delayed / Attendee Follow-ups all pick it up).
// ---------------------------------------------------------------------------
export const MAX_FU = 10;
export function cleanPlan(plan, label) {
  if (!Array.isArray(plan) || !plan.length) throw Object.assign(new Error(`${label}: keep at least one follow-up`), { status: 400 });
  if (plan.length > MAX_FU) throw Object.assign(new Error(`${label}: at most ${MAX_FU} follow-ups`), { status: 400 });
  return plan.map((p, i) => {
    const days = Math.floor(Number(p?.days));
    if (!Number.isFinite(days) || days < 0 || days > 365) throw Object.assign(new Error(`${label}: FU${i + 1} days must be 0 – 365`), { status: 400 });
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(p?.time || ""))) throw Object.assign(new Error(`${label}: FU${i + 1} needs a time of day`), { status: 400 });
    return { days, time: p.time };
  });
}
// a step that is already in the past (old leads) is scheduled for the next working slot instead of "overdue since March"
const fresh = (planned, cfg, now) => (planned < now ? adj(now, cfg) : planned);
export async function addStepsToExistingLeads(cfg) {
  const now = new Date(), ops = [];
  let leads = 0, steps = 0, removed = 0;
  for await (const l of Lead.find({}, "ts workshop fus d1Fus d2Fus d3Fus").lean().cursor()) {
    const $push = {}, $set = {};
    // target = how many steps this lead should have: lead calls follow the lead plan; attendee calls follow the attendee plan
    // cut to what the lead's WORKSHOP needs (Settings -> Workshops)
    const sync = (set, plan, base, target) => {
      const cur = l[set] || [];
      if (!cur.length) return;
      if (cur.length > target) {
        // a step was REMOVED in Settings: drop the pending steps beyond the plan (calls already made stay as history)
        const keep = cur.filter((f, i) => i < target || f.actual);
        if (keep.length !== cur.length) { $set[set] = keep; removed += cur.length - keep.length; }
        return;
      }
      if (cur.length === target) return;
      const closed = cur.some((f) => f.skipped); // auto-closed lead (Not interested / Wrong number): new steps stay closed
      const slots = planFor(base, cfg, plan);
      $push[set] = { $each: slots.slice(cur.length, target).map((x) => ({ planned: fresh(x.planned, cfg, now), ...(closed ? { skipped: true } : {}) })) };
      steps += target - cur.length;
    };
    sync("fus", cfg.plan, l.ts || now, cfg.plan.length);
    // attendee follow-ups were planned from the day the person was marked present = the day of their first step
    for (const set of ATTSETS) {
      const first = (l[set] || [])[0]?.planned;
      if (first) sync(set, cfg.attPlan, new Date(+new Date(first) - (+cfg.attPlan[0].days || 0) * 864e5), Math.min(cfg.attPlan.length, wsInfo(cfg, l.workshop).fu));
    }
    const update = {};
    if (Object.keys($push).length) update.$push = $push;
    if (Object.keys($set).length) update.$set = $set;
    if (Object.keys(update).length) { ops.push({ updateOne: { filter: { _id: l._id }, update } }); leads++; }
    if (ops.length >= 500) await Lead.bulkWrite(ops.splice(0));
  }
  if (ops.length) await Lead.bulkWrite(ops);
  return { leads, steps, removed };
}

// how many follow-ups Settings declares for a track — anything beyond that is never shown or counted
export const planLen = (cfg, set) => (set === "fus" ? cfg.plan : cfg.attPlan)?.length ?? Infinity;

// ---------------------------------------------------------------------------
// The ONE intake sheet (Google Sheet shared as "Anyone with the link: Viewer")
// ---------------------------------------------------------------------------
export const csvUrl = (u) => {
  const id = u.match(/\/d\/([\w-]+)/)?.[1];
  if (!id) throw new Error("Invalid sheet link");
  return `https://docs.google.com/spreadsheets/d/${id}/export?format=csv&gid=${u.match(/gid=(\d+)/)?.[1] || "0"}`;
};
export function parseCsv(t) {
  const rows = []; let r = [], c = "", q = false;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (q) { if (ch === '"') { if (t[i + 1] === '"') { c += '"'; i++; } else q = false; } else c += ch; }
    else if (ch === '"') q = true;
    else if (ch === ",") { r.push(c); c = ""; }
    else if (ch === "\n") { r.push(c); rows.push(r); r = []; c = ""; }
    else if (ch !== "\r") c += ch;
  }
  if (c || r.length) { r.push(c); rows.push(r); }
  return rows;
}
// dd/mm/yyyy [hh:mm[:ss]] in India time (what the sheet's Timestamp column holds)
export const pdate = (s) => {
  if (!s) return null;
  const m = s.trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[ ,]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  if (m) return U(new Date(Date.UTC(+m[3], +m[2] - 1, +m[1], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0))));
  const d = new Date(s);
  return isNaN(d) ? null : d;
};

export async function callerNames() {
  const users = await Team.callers();
  return [...new Set(users.map(leadCallerName).filter(Boolean))];
}

// ---------------------------------------------------------------------------
// Automatic assignment (weighted round-robin, set up in Settings)
// ---------------------------------------------------------------------------
export const QUEUES = ["new", "d1", "d2", "d3"];
export function cleanAssign(a) {
  const out = { keepSame: a?.keepSame !== false, queues: {} };
  for (const k of QUEUES) {
    const q = a?.queues?.[k] || {}, seen = new Set();
    out.queues[k] = {
      mode: ["off", "manual", "auto"].includes(q.mode) ? q.mode : k === "new" ? "auto" : "off",
      people: (Array.isArray(q.people) ? q.people : []).flatMap((p) => {
        const name = String(p?.name || "").trim().slice(0, 80), low = name.toLowerCase();
        if (!name || seen.has(low)) return [];
        seen.add(low);
        const share = Math.floor(Number(p.share));
        return [{ name, on: !!p.on, share: Number.isFinite(share) ? Math.max(1, Math.min(100, share)) : 1, present: p.present !== false }];
      }),
    };
  }
  return out;
}
// Everyone who can take work right now (active people who have this app), lower-case name -> the name as the team knows it.
export async function activeNameMap() {
  const m = new Map();
  for (const u of await Team.active()) { const n = leadCallerName(u); if (n && !m.has(n.toLowerCase())) m.set(n.toLowerCase(), n); }
  return m;
}
// who can receive in this column: ticked + present people WHO ARE STILL ON THE TEAM (someone switched off on the Users page, or
// who lost the app, must stop receiving leads even if the column still lists them). A column that was never set up = every
// active caller, equal shares (that is how auto-assign worked before this setting existed).
async function eligible(q) {
  if (!q.people?.length) return (await callerNames()).map((name) => ({ name, share: 1 }));
  const active = await activeNameMap();
  return q.people.filter((p) => p.on && p.present && p.share > 0 && active.has(p.name.toLowerCase())).map((p) => ({ ...p, name: active.get(p.name.toLowerCase()) }));
}
// A sheet cell like "-", "NA" or "Unassigned" is NOT a person: it must not stop the automatic assignment.
const NOT_A_NAME = /^(?:[-–—.?_]+|n\/?a|none|nil|null|no one|nobody|unassigned|not assigned|tbd|tba|pending)$/i;
export const cleanAsg = (v) => { const t = String(v ?? "").replace(/\s+/g, " ").trim(); return NOT_A_NAME.test(t) ? "" : t; };

// A person who registers AGAIN goes back to the closer who had them before, and ONLY to that closer.
//   regs      = that person's earlier registrations (leads)      teamNames = lower-case name -> name, for the people still on the team
// The newest earlier registration that had a closer decides. If that closer has left the team (or nobody ever had the lead),
// "" is returned and the normal automatic assignment applies.
export function returningCloser(regs, teamNames) {
  const newest = [...(regs || [])].sort((a, b) => +(b.sheetSeenTs || b.ts || 0) - +(a.sheetSeenTs || a.ts || 0));
  for (const l of newest) {
    const n = String(l.assignedTo || "").trim();
    if (n) return teamNames.get(n.toLowerCase()) || "";
  }
  return "";
}

// today's hand-outs per column — the ratio is kept fair within a day, so someone who was away is not flooded when they come back.
// Names are stored with "." and "$" escaped: a caller called "Dr. Mehta" used to break the save (MongoDB treats "." as a path),
// the error was swallowed, and every import then started from zero — so the first person in the list got everything.
const ASSIGN_STATE = "assignState";
const enc = (n) => String(n).replace(/[%.$]/g, (c) => ({ "%": "%25", ".": "%2E", "$": "%24" }[c]));
const dec = (n) => String(n).replace(/%(25|2E|24)/g, (_, h) => ({ 25: "%", "2E": ".", 24: "$" }[h]));
const decodeKeys = (o) => Object.fromEntries(Object.entries(o || {}).map(([k, v]) => [dec(k), v]));
const loadState = async () => {
  const s = (await LeadConfig.findById(ASSIGN_STATE).lean())?.v, today = dateKey(new Date());
  if (!s || s.date !== today) return { date: today, counts: {}, last: {} };
  const out = { date: today, counts: {}, last: {} };
  for (const q of QUEUES) { out.counts[q] = decodeKeys(s.counts?.[q]); out.last[q] = decodeKeys(s.last?.[q]); }
  return out;
};
let stamp = 0; const nextStamp = () => (stamp = Math.max(Date.now(), stamp + 1));
export async function assigner(queue, cfgIn) {
  const cfg = cfgIn || (await getCfg()), q = cfg.assign.queues[queue], state = await loadState();
  const counts = (state.counts[queue] ||= {}), last = (state.last[queue] ||= {});
  const delta = {}, stamps = {}; let wiped = false;
  const on = q.mode === "auto" ? await eligible(q) : [];
  const ratio = (p) => (counts[p.name] || 0) / p.share;
  return {
    on: on.length > 0,
    mode: q.mode,
    // prefer = the lead's own caller: kept when "keep with the same person" is on and they are ticked here
    pick(prefer) {
      if (!on.length) return "";
      let c = prefer && cfg.assign.keepSame ? on.find((p) => p.name.toLowerCase() === String(prefer).toLowerCase()) : null;
      // fewest so far (by share); on a tie the person who was given work LEAST RECENTLY goes first, so a quiet day does not
      // always start with the same name at the top of the list
      if (!c) c = on.reduce((b, p) => { const rp = ratio(p), rb = ratio(b); return rp < rb || (rp === rb && (last[p.name] || 0) < (last[b.name] || 0)) ? p : b; });
      counts[c.name] = (counts[c.name] || 0) + 1;
      delta[c.name] = (delta[c.name] || 0) + 1;
      last[c.name] = stamps[c.name] = nextStamp();
      return c.name;
    },
    reset() { for (const k of Object.keys(counts)) delete counts[k]; for (const k of Object.keys(delta)) delete delta[k]; wiped = true; },
    // Saved as increments, never as a whole-document overwrite: an import, a payment and a manual "add lead" can run at the same
    // moment, and each one used to overwrite the others' counts with its own stale copy.
    async save() {
      if (!wiped && !Object.keys(delta).length) return;
      try {
        const path = `v.counts.${queue}`;
        // a new day starts a fresh document (a duplicate-key error just means today's document already exists)
        await LeadConfig.updateOne({ _id: ASSIGN_STATE, "v.date": { $ne: state.date } }, { $set: { v: { date: state.date, counts: {}, last: {} } } }, { upsert: true }).catch((e) => { if (e.code !== 11000) throw e; });
        if (wiped) await LeadConfig.updateOne({ _id: ASSIGN_STATE }, { $set: { [path]: {} } });
        const $inc = {}, $set = {};
        for (const [n, c] of Object.entries(delta)) { $inc[`${path}.${enc(n)}`] = c; $set[`v.last.${queue}.${enc(n)}`] = stamps[n]; }
        if (Object.keys($inc).length) await LeadConfig.updateOne({ _id: ASSIGN_STATE }, { $inc, $set });
        for (const k of Object.keys(delta)) delete delta[k];
        wiped = false;
      } catch (e) { console.error("[assign] could not save today's hand-out counts:", e.message); }
    },
  };
}
// Deal n items to people by a ratio, exactly: 100 items at 2 : 1 : 1 -> 50 / 25 / 25 (the leftovers go to the biggest remainders).
// Returns one name per item, interleaved so nobody gets all their items in one block. people: [{ name, share }]
export function dealByRatio(n, people) {
  if (!n || !people.length) return [];
  const tot = people.reduce((a, p) => a + p.share, 0), quota = people.map((p) => (n * p.share) / tot), give = quota.map(Math.floor);
  let left = n - give.reduce((a, b) => a + b, 0);
  quota.map((q, i) => [q - Math.floor(q), i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]).slice(0, left).forEach(([, i]) => give[i]++);
  const got = people.map(() => 0), out = [];
  for (let k = 0; k < n; k++) {
    let bi = -1, bv = Infinity;
    give.forEach((g, i) => { if (got[i] < g && got[i] / g < bv) { bv = got[i] / g; bi = i; } });
    got[bi]++; out.push(people[bi].name);
  }
  return out;
}
export function cleanDealPeople(list) {
  const seen = new Set();
  return (Array.isArray(list) ? list : []).flatMap((p) => {
    const name = String(p?.name || "").trim().slice(0, 80), low = name.toLowerCase();
    if (!name || seen.has(low)) return [];
    seen.add(low);
    const share = Math.floor(Number(p.share));
    return [{ name, share: Number.isFinite(share) ? Math.max(1, Math.min(100, share)) : 1 }];
  });
}

// Day 1 / Day 2 calls: give them their own caller when that column is on Auto
export function autoAssignDay(l, d, A) {
  if (!A.on || l[`d${d}Assigned`]) return;
  const name = A.pick(l.assignedTo);
  if (!name) return;
  l[`d${d}Assigned`] = name; l[`d${d}By`] = "auto";
  trail(l, "assign", `Day ${d} calls assigned to ${name} (automatic)`);
}
// Leads that came in while nobody was ticked / present (or while the column was on Manual) stay unassigned for ever otherwise,
// because the import only assigns a lead the moment it is created. This hands them out as soon as somebody can take them.
// A person who registered before always goes back to their earlier closer (see returningCloser), even while the column is on Manual.
export async function assignUnassigned(cfgIn) {
  const cfg = cfgIn || (await getCfg()), A = await assigner("new", cfg);
  const now = new Date(), ops = [];
  let n = 0;
  const filter = { locked: { $ne: true }, $or: [{ assignedTo: { $exists: false } }, { assignedTo: null }, { assignedTo: "" }], fus: { $not: { $elemMatch: { actual: { $ne: null } } } } };
  const waiting = await Lead.find(filter, "assignedTo phone10 emailKey ts").sort({ ts: 1 }).limit(2000).lean();
  if (!waiting.length) return 0;
  // everyone who registered before, found with ONE query (not one per lead)
  const tens = [...new Set(waiting.map((l) => l.phone10).filter(Boolean))], mails = [...new Set(waiting.map((l) => l.emailKey).filter(Boolean))];
  const or = [...(tens.length ? [{ phone10: { $in: tens } }] : []), ...(mails.length ? [{ emailKey: { $in: mails } }] : [])];
  const known = or.length ? await Lead.find({ $or: or, assignedTo: { $nin: [null, ""] } }, "assignedTo phone10 emailKey ts sheetSeenTs").lean() : [];
  const byTen = new Map(), byMail = new Map(), team = known.length ? await activeNameMap() : new Map();
  const put = (m, k, l) => { if (k) m.set(k, [...(m.get(k) || []), l]); };
  for (const k of known) { put(byTen, k.phone10, k); put(byMail, k.emailKey, k); }
  for (const l of waiting) {
    const regs = [...new Map([...(byTen.get(l.phone10) || []), ...(byMail.get(l.emailKey) || [])].filter((k) => String(k._id) !== String(l._id)).map((k) => [String(k._id), k])).values()];
    const back = regs.length ? returningCloser(regs, team) : "";
    const name = back || A.pick("");
    if (!name) continue;
    n++;
    const set = back ? { assignedTo: name, assignedBy: "returning", assignedAt: now, locked: true } : { assignedTo: name, assignedBy: "auto", assignedAt: now };
    ops.push({ updateOne: { filter: { _id: l._id }, update: { $set: set, $push: { trail: trailOp("assign", back ? `Assigned to ${name} (returning lead — same closer as before)` : `Assigned to ${name} (automatic)`) } } } });
    if (ops.length >= 500) await Lead.bulkWrite(ops.splice(0));
  }
  if (ops.length) await Lead.bulkWrite(ops);
  await A.save();
  return n;
}
// "Share out again": re-deal the OPEN leads of one column (nobody has called yet; not hand-assigned by an admin) by the ratio
export async function reshare(queue) {
  if (!QUEUES.includes(queue)) throw Object.assign(new Error("Unknown column"), { status: 400 });
  const cfg = await getCfg(), A = await assigner(queue, cfg);
  if (!A.on) throw Object.assign(new Error("Set this column to Auto and tick at least one present person first"), { status: 400 });
  A.reset();
  const d = Number(queue[1]) || 1, now = new Date(), ops = [];
  const filter = queue === "new"
    ? { locked: { $ne: true }, "fus.actual": { $exists: false }, $or: [{ assignedTo: { $in: [null, ""] } }, { assignedBy: "auto" }] }
    : { ["day" + d]: true, [`d${d}Fus.actual`]: { $exists: false }, $or: [{ [`d${d}Assigned`]: { $in: [null, ""] } }, { [`d${d}By`]: "auto" }] };
  let total = 0, moved = 0;
  for await (const l of Lead.find(filter, "assignedTo d1Assigned d2Assigned d3Assigned").sort({ ts: 1 }).lean().cursor()) {
    total++;
    const field = queue === "new" ? "assignedTo" : `d${d}Assigned`, name = A.pick(queue === "new" ? "" : l.assignedTo);
    if (!name || name === l[field]) continue;
    moved++;
    ops.push({ updateOne: { filter: { _id: l._id }, update: {
      $set: queue === "new" ? { assignedTo: name, assignedBy: "auto", assignedAt: now } : { [field]: name, [`d${d}By`]: "auto" },
      $push: { trail: trailOp("assign", `${queue === "new" ? "" : `Day ${d} calls `}${l[field] ? `moved from ${l[field]} to ${name}` : `assigned to ${name}`} (shared out again)`) },
    } } });
    if (ops.length >= 500) await Lead.bulkWrite(ops.splice(0));
  }
  if (ops.length) await Lead.bulkWrite(ops);
  await A.save();
  return { total, moved };
}

// ---- Google Sheet connection --------------------------------------------------------------
// Preferred: a small Google Apps Script "web app" attached to the sheet (see backend/sheet/SalesSheet.gs).
// It lets the server READ the private sheet and WRITE Level / Profession / City back to the right row.
// Fallback (read-only): a sheet shared as "Anyone with the link: Viewer".
const sheetOn = (cfg) => !!(cfg.sheetUrl && cfg.sheetToken);
// Google answers a server's request with an HTML error page / a dropped connection every now and then (quota hiccups,
// Apps Script cold starts, Render waking up). So: a time limit, up to 3 tries, and when it still fails the REAL reason
// is reported (HTTP status + what Google said) instead of one generic sentence.
const soft = (m) => Object.assign(new Error(m), { transient: true });
const snippet = (t) => String(t).replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 160);
let lastAttempts = 1;
async function scriptOnce(cfg, body) {
  const url = cfg.sheetUrl.trim(), ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), 45_000);
  let res, txt;
  try {
    res = await fetch(body ? url : `${url}${url.includes("?") ? "&" : "?"}token=${encodeURIComponent(cfg.sheetToken)}&action=read`, {
      method: body ? "POST" : "GET", redirect: "follow", signal: ctrl.signal,
      headers: body ? { "Content-Type": "text/plain;charset=utf-8" } : undefined,
      body: body ? JSON.stringify({ token: cfg.sheetToken, ...body }) : undefined,
    });
    txt = await res.text();
  } catch (e) {
    throw soft(e?.name === "AbortError" ? "Google took longer than 45 seconds to answer" : `Could not reach Google (${e?.cause?.code || e?.cause?.message || e?.message || "network error"})`);
  } finally { clearTimeout(timer); }
  let j;
  try { j = JSON.parse(txt); } catch {
    const sn = snippet(txt), login = /sign in|accounts\.google|authorization/i.test(sn);
    const err = new Error(`Google did not return data (HTTP ${res.status}): ${sn || "empty answer"}${login ? " — re-deploy the script as a Web app with access “Anyone”" : ""}`);
    err.transient = !login && (res.status >= 500 || res.status === 429 || res.status === 200 || res.status === 302);
    throw err;
  }
  if (!j.ok) {
    const err = new Error(j.error || "Google Script refused the request (check the secret key)");
    err.transient = /too many|timed out|try again|temporar|rate limit|service invoked|unavailable/i.test(err.message);
    throw err;
  }
  return j;
}
export async function scriptCall(cfg, body) {
  let err;
  for (let a = 1; a <= 3; a++) {
    try { const j = await scriptOnce(cfg, body); lastAttempts = a; return j; }
    catch (e) { err = e; if (!e.transient || a === 3) break; await new Promise((r) => setTimeout(r, a * 4000)); }
  }
  lastAttempts = 3;
  throw err;
}
export async function readSheetRows(cfg) {
  if (sheetOn(cfg)) return (await scriptCall(cfg)).rows;
  if (!cfg.intakeSheet) throw new Error("Connect the Google Sheet in Settings first");
  const res = await fetch(csvUrl(cfg.intakeSheet), { redirect: "follow" }), txt = await res.text();
  if (!res.ok || txt.startsWith("<")) throw new Error("Cannot read sheet — connect it with the Google Script (Settings) or share it as 'Anyone with the link: Viewer'");
  return parseCsv(txt);
}

const SYNC_ID = "sync";
const saveSync = (v) => LeadConfig.findByIdAndUpdate(SYNC_ID, { v: { at: new Date(), ...v } }, { upsert: true }).catch(() => {});
const logImport = (v) => LeadImportLog.create({ at: new Date(), ...v }).catch((e) => console.error("[leads] import log failed:", e.message));
export const importLog = (limit = 100) => LeadImportLog.find().sort({ at: -1 }).limit(limit).lean();
export const lastSync = async () => (await LeadConfig.findById(SYNC_ID).lean())?.v || null;

// Level / Profession / City typed by callers in the app -> written into the same row of the Google Sheet.
let pushing = false;
export async function pushDirty() {
  if (pushing) return { pushed: 0 };
  pushing = true;
  try {
    const cfg = await getCfg();
    if (!sheetOn(cfg)) return { pushed: 0, skipped: true };
    const leads = await Lead.find({ sheetDirty: true }).limit(300);
    if (!leads.length) return { pushed: 0 };
    const updates = leads.map((l) => ({ phone: l.phone10 || l.phone, level: l.level || "", profession: l.profession || "", city: l.city || "", callStatus: l.callStatus || "", msgSent: l.msgSent || "" }));
    const r = await scriptCall(cfg, { action: "write", updates });
    // rows the script could not find (lead was not typed in the sheet, e.g. added manually) are not retried forever
    await Lead.updateMany({ _id: { $in: leads.map((l) => l._id) } }, { sheetDirty: false });
    return { pushed: r.updated || 0, missing: r.missing || [] };
  } finally {
    pushing = false;
  }
}
export const pushSoon = () => pushDirty().catch((e) => console.error("[leads] sheet write-back failed (will retry):", e.message));

let syncing = false;
// by = who clicked it ({ name, email }); null for the automatic 5-minute run
export async function syncIntake(by = null) {
  if (syncing) throw new Error("An import is already running — try again in a minute");
  syncing = true;
  const who = { by: by?.name || by?.email || "Automatic", byEmail: by?.email || "", trigger: by ? "manual" : "auto" };
  const prev = await lastSync();
  try {
    const cfg = await getCfg();
    const rows = await readSheetRows(cfg), hi = rows.findIndex((r) => r.some((c) => /phone/i.test(c)));
    const tries = lastAttempts;
    if (hi < 0) throw new Error("No header row containing 'Lead Phone'");
    const H = rows[hi].map((h) => String(h).trim().toLowerCase()), col = (re) => H.findIndex((h) => re.test(h));
    // "Workshop Name" also contains "name" — the lead's name column is the one that is NOT the workshop
    const ix = { ts: col(/timestamp/), name: col(/^(?!.*workshop).*name/), email: col(/email/), phone: col(/phone/), utw: col(/utw/), asg: col(/assigned/), ws: col(/workshop/), lvl: col(/level/), pro: col(/profession/), city: col(/city/), link: col(/whatsapp.*link/), sent: col(/msg.*sent/) };
    const cell = (r, i) => (i >= 0 ? String(r[i] ?? "").trim() : "");

    // oldest row first, so a person who registered twice in one batch gets their registrations in the right order
    const data = rows.slice(hi + 1).map((r) => ({ r, phone: cell(r, ix.phone).replace(/\D/g, ""), rowTs: pdate(cell(r, ix.ts)) })).filter((x) => x.phone).sort((a, b) => (+a.rowTs || 0) - (+b.rowTs || 0));
    await backfillEmailKeys();
    // one query for every existing lead instead of one per row — matched by phone AND by email.
    // One person can have SEVERAL leads (one per registration), so these maps hold lists.
    const tens = [...new Set(data.map((x) => x.phone.slice(-10)))];
    const mails = [...new Set(data.map((x) => normEmail(cell(x.r, ix.email))).filter(Boolean))];
    const existing = new Map(), existingMail = new Map();
    const addTo = (m, k, l) => { if (!k) return; const a = m.get(k) || []; if (!a.includes(l)) { a.push(l); m.set(k, a); } };
    const remember = (l) => { addTo(existing, l.phone10 || l.key.slice(-10), l); addTo(existingMail, l.emailKey, l); };
    const seenIds = new Map(); // the same document must be ONE object, however it was found
    const keep = (l) => { const k = String(l._id); if (!seenIds.has(k)) seenIds.set(k, l); return seenIds.get(k); };
    for (let i = 0; i < tens.length; i += 1000) {
      const part = tens.slice(i, i + 1000);
      for (const l of await Lead.find({ $or: [{ phone10: { $in: part } }, { key: { $in: [...part, ...part.map((n) => "91" + n)] } }] })) remember(keep(l));
    }
    for (let i = 0; i < mails.length; i += 1000)
      for (const l of await Lead.find({ emailKey: { $in: mails.slice(i, i + 1000) } })) remember(keep(l));

    // workshop names: "Delhi Workshop" and "delhi  workshop" are the same filter — the first spelling that was used wins
    const wsCanon = new Map((await Lead.distinct("workshop")).filter(Boolean).map((w) => [w.toLowerCase(), w]));
    const canonWs = (v) => { const w = cleanWorkshop(v); if (!w) return ""; if (!wsCanon.has(w.toLowerCase())) wsCanon.set(w.toLowerCase(), w); return wsCanon.get(w.toLowerCase()); };

    const A = await assigner("new", cfg), teamNames = await activeNameMap();
    let added = 0, updated = 0, byEmailMatched = 0, again = 0;
    const newLeads = []; // leads created by THIS import (used to send the arrival WhatsApp)
    const touched = new Set(); // leads already handled in this import
    const rowErrors = [];
    const regTs = (l) => +(l.sheetSeenTs || l.ts || 0);
    for (const { r, phone, rowTs } of data) {
     try { // one bad row must never stop the other leads from arriving
      const f = { name: cell(r, ix.name), email: cell(r, ix.email), utwDate: cell(r, ix.utw), level: cell(r, ix.lvl), profession: cell(r, ix.pro), city: cell(r, ix.city), workshop: canonWs(cell(r, ix.ws)), waLink: cell(r, ix.link) };
      const sentCell = cell(r, ix.sent); // "Sent …": a message (e.g. from Pabbly) already went out for this row — never send it again
      const sheetAsgRaw = cleanAsg(cell(r, ix.asg)), sheetAsg = teamNames.get(sheetAsgRaw.toLowerCase()) || sheetAsgRaw, ten = phone.slice(-10), mail = normEmail(f.email);
      // Everyone this person has been so far: same phone, or the same email (typed with a new phone number)
      const byTen = existing.get(ten) || [], cands = [...new Set([...byTen, ...(mail ? existingMail.get(mail) || [] : [])])];
      const viaEmail = !byTen.length && cands.length > 0;
      let ex = null, fresh = false, latest = null;
      if (cands.length) {
        latest = cands.reduce((b, l) => (regTs(l) > regTs(b) ? l : b));
        // the row of a registration we already have: its timestamp is the registration's timestamp
        if (rowTs) ex = cands.find((l) => Math.abs(regTs(l) - rowTs) <= 1000 || Math.abs(+(l.ts || 0) - rowTs) <= 1000) || null;
        // A NEWER row (made in the last 24 h) = the same person registering AGAIN — for the same workshop or another one.
        // It is a registration of its own: new lead, new follow-ups, new attendance. A second row within 10 minutes for the same
        // workshop is a double click on the form, not a new registration.
        const twin = f.workshop && (latest.workshop || "").toLowerCase() === f.workshop.toLowerCase() && rowTs && rowTs - regTs(latest) < 10 * 6e4;
        fresh = !ex && !!rowTs && rowTs - regTs(latest) > 1000 && Date.now() - rowTs < 864e5 && Date.now() - rowTs > -36e5 && !twin;
        // old / unmatched row: a person with ONE lead is updated as before; with several leads it is history — nothing to apply
        if (!ex && !fresh) { if (cands.length === 1) ex = cands[0]; else continue; }
        // the same person typed twice with two phone numbers: the first row wins, so the number doesn't flip back and forth on every import
        if (ex && viaEmail && touched.has(ex)) continue;
      }
      if (ex) {
        touched.add(ex);
        // the sheet overwrites / corrects fields — a blank cell never wipes what the app already has,
        // and what a caller just typed in the app is never overwritten by an older sheet value
        const wasWs = ex.workshop || "";
        Object.entries(f).forEach(([k, v]) => { if (v && !(ex.sheetDirty && ["level", "profession", "city"].includes(k))) ex[k] = v; });
        if (sentCell && !ex.waWelcomeAt) { ex.waWelcomeAt = new Date(); ex.msgSent = sentCell; trail(ex, "whatsapp", `Welcome already sent (sheet says: ${sentCell}) — not sending again`, "Sheet"); }
        if (f.name && ex.nameGuess) ex.nameGuess = false; // the sheet gave the real name of a lead that a payment created with a guessed one
        if (f.workshop && f.workshop !== wasWs) trail(ex, "workshop", wasWs ? `Workshop changed from ${wasWs} to ${f.workshop} (sheet)` : `Workshop: ${f.workshop} (sheet)`);
        if (viaEmail && ex.phone10 !== ten) ex.phone = phone;
        if (sheetAsg && !ex.locked && ex.assignedTo !== sheetAsg) {
          trail(ex, "assign", ex.assignedTo ? `Reassigned from ${ex.assignedTo} to ${sheetAsg} (from the sheet)` : `Assigned to ${sheetAsg} (from the sheet)`);
          ex.assignedTo = sheetAsg; ex.assignedBy = "sheet"; ex.assignedAt = new Date();
        }
        if (ex.isModified()) { await ex.save(); updated++; if (viaEmail) byEmailMatched++; }
        remember(ex);
      } else {
        const ts = rowTs || new Date(), n = cands.length + 1;
        // A returning person goes back to the closer who had them before, and ONLY to that closer (unless the sheet's
        // "Assigned To" names somebody on purpose). If that closer has left the team, the normal automatic assignment applies.
        const back = sheetAsg ? "" : returningCloser(cands, teamNames);
        const autoName = sheetAsg || back ? "" : A.pick(latest?.assignedTo), owner = sheetAsg || back || autoName;
        const how = sheetAsg ? "from the sheet" : back ? "returning lead — same closer as before" : "automatic";
        const story = [{ at: new Date(), type: "entered", text: n > 1 ? `Registered again (registration #${n})${f.workshop ? " · " + f.workshop : ""} — new row in the sheet` : `Lead came in from the sheet${f.workshop ? " · " + f.workshop : ""}`, by: "System" }];
        if (owner) story.push({ at: new Date(), type: "assign", text: `Assigned to ${owner} (${how})`, by: "System" });
        // the first registration keeps the plain phone number as its key; later ones get "<phone>#<time>"
        const key = cands.length ? `${phone}#${+ts}` : phone;
        const lead = await Lead.create({ ...f, key, phone, ts, sheetSeenTs: rowTs || undefined, source: "sheet", assignedTo: owner, assignedBy: owner ? (sheetAsg ? "sheet" : back ? "returning" : "auto") : undefined, assignedAt: owner ? new Date() : undefined, ...(back ? { locked: true } : {}), fus: planNew(ts, cfg), trail: story, ...(sentCell ? { waWelcomeAt: new Date(), msgSent: sentCell } : {}) });
        remember(keep(lead)); touched.add(lead);
        added++; if (n > 1) again++; newLeads.push({ id: String(lead._id), owner, ts });
      }
     } catch (e) { rowErrors.push(`${phone}: ${e.code === 11000 ? "duplicate registration" : e.message}`); console.error("[sheet] row skipped:", phone, e.message); }
    }
    await A.save();
    const swept = await assignUnassigned(cfg).catch((e) => { console.error("[sheet] could not assign waiting leads:", e.message); return 0; });
    const res = { added, updated, byEmailMatched, again, rows: data.length, ok: true, ...(swept ? { assignedWaiting: swept } : {}), ...(rowErrors.length ? { rowErrors: rowErrors.slice(0, 5), skippedRows: rowErrors.length } : {}) };
    await saveSync(res);
    // every click is logged; the silent 5-minute run only when it changed something (or when it is working again after failures)
    const back = prev && prev.ok === false && !by;
    if (by || added || updated || back)
      await logImport({ ...who, ...res, note: back ? `Working again after ${prev.streak || 1} failed check${(prev.streak || 1) > 1 ? "s" : ""}` : tries > 1 ? `Google needed ${tries} tries` : rowErrors.length ? `${rowErrors.length} row(s) skipped: ${rowErrors[0]}` : undefined });
    return { added, updated, byEmailMatched, again, newLeads };
  } catch (e) {
    // the 5-minute run fails with the same message again and again while Google is down — log the first one, not every one
    const streak = prev && prev.ok === false && prev.error === e.message ? (prev.streak || 1) + 1 : 1;
    await saveSync({ ok: false, error: e.message, streak });
    if (by || streak === 1) await logImport({ ...who, added: 0, updated: 0, byEmailMatched: 0, rows: 0, ok: false, error: e.message, note: lastAttempts > 1 ? `Tried ${lastAttempts} times` : undefined });
    throw e;
  } finally {
    syncing = false;
  }
}

// ---------------------------------------------------------------------------
// Activity log
// ---------------------------------------------------------------------------
export const logAct = (l, step, f, by, set, cfg) =>
  LeadActivity.create({
    stage: set === "fus" ? "Lead" : `Day ${set[1]}`, key: l.key, name: l.name,
    caller: setOwner(l, set) || l.assignedTo,
    step, status: f.status, note: f.note, at: f.actual, by, delayMs: Math.max(0, f.actual - (cfg ? dueAt(f, cfg) : f.planned)),
  });

// ---------------------------------------------------------------------------
// Daily Board, snapshot, reports
// ---------------------------------------------------------------------------
export async function board() {
  const cfg = await getCfg(), now = new Date(), sod = startOfDay(now), eod = endOfDay(now);
  const leads = await Lead.find().select("-trail").lean(), acts = await LeadActivity.find({ at: { $gte: sod } }).lean(), R = {}, esc = [];
  let newToday = 0;
  const r = (k) => (R[k || "Unassigned"] ||= { caller: k || "Unassigned", leads: 0, due: 0, done: 0, overdue: 0, escalated: 0, callbacks: 0 });
  for (const l of leads) {
    const x = r(l.assignedTo); x.leads++; if (l.ts >= sod) newToday++;
    ALLSETS.forEach((set) => (l[set] || []).forEach((f, i, arr) => {
      if (f.actual || f.skipped || !f.planned || i >= planLen(cfg, set) || (i && !arr[i - 1].actual && !arr[i - 1].skipped)) return;
      const y = r(setOwner(l, set) || l.assignedTo), p = dueAt(f, cfg);
      if (p <= eod) y.due++;
      if (overdueAfter(p, cfg) < now) {
        y.overdue++;
        const h = (now - p) / 36e5;
        if (h >= cfg.escalateHours) { y.escalated++; esc.push({ name: l.name, phone: l.phone, caller: y.caller, step: i + 1, hours: Math.round(h) }); }
      }
    }));
    if ((l.fus || []).some((f) => needsWhen(f.status) && f.callbackAt && new Date(f.callbackAt) <= eod)) x.callbacks++;
  }
  for (const a of acts) r(a.caller).done++;
  return { newToday, unassigned: leads.filter((l) => !l.assignedTo).length, rows: Object.values(R), escalations: esc.sort((a, b) => b.hours - a.hours).slice(0, 25) };
}
export const snapshot = async () => LeadSnapshot.updateOne({ date: dateKey(new Date()) }, { data: await board() }, { upsert: true });

export async function reports(user, months) {
  let from = new Date(0);
  if (months > 0) { const l = L(new Date()); l.setUTCMonth(l.getUTCMonth() - months + 1, 1); l.setUTCHours(0, 0, 0, 0); from = U(l); }
  const leads = await Lead.find({ ...mineFilter(user), ts: { $gte: from } }).select("-trail").lean();
  const acts = await LeadActivity.find({ at: { $gte: from }, ...(canSee(user) ? {} : { caller: nameRe(user) }) }).lean();
  const M = {}, C = {}, O = {}, W = {}, wsOf = new Map(leads.map((l) => [l.key, l.workshop || "No workshop"]));
  const m = (k) => (M[k] ||= { month: k, leads: 0, contacted: 0, connected: 0, day1: 0, day2: 0, calls: 0 });
  const c = (k) => (C[k || "Unassigned"] ||= { caller: k || "Unassigned", leads: 0, calls: 0, connected: 0, day1: 0, day2: 0 });
  const w = (k) => (W[k] ||= { workshop: k, leads: 0, contacted: 0, connected: 0, day1: 0, day2: 0, calls: 0 });
  for (const l of leads) {
    const x = m(monthKey(l.ts)), y = c(l.assignedTo), z = w(l.workshop || "No workshop"); x.leads++; y.leads++; z.leads++;
    if ((l.fus || []).some((f) => f.actual)) z.contacted++;
    if ((l.fus || []).some((f) => f.status === ENROLLED)) z.connected++; // "connected" in these numbers = Already enrolled
    if (l.day1) z.day1++; if (l.day2) z.day2++;
    if ((l.fus || []).some((f) => f.actual)) x.contacted++;
    if ((l.fus || []).some((f) => f.status === ENROLLED)) { x.connected++; y.connected++; }
    if (l.day1) { x.day1++; y.day1++; } if (l.day2) { x.day2++; y.day2++; }
  }
  for (const a of acts) { m(monthKey(a.at)).calls++; c(a.caller).calls++; O[a.status] = (O[a.status] || 0) + 1; if (wsOf.has(a.key)) w(wsOf.get(a.key)).calls++; }
  return { months: Object.values(M).sort((a, b) => (a.month < b.month ? -1 : 1)), callers: Object.values(C), outcomes: O, workshops: Object.values(W).sort((a, b) => b.leads - a.leads) };
}

// Live race for everyone: per caller, calls done today vs calls still waiting today. No phone numbers, no lead details —
// callers may all see this. Cached for a few seconds because every signed-in person polls it.
let progCache = { at: 0, v: null };
export const bustProgress = () => { progCache.at = 0; };
export async function progress() {
  if (progCache.v && Date.now() - progCache.at < 8000) return progCache.v;
  const cfg = await getCfg(), now = new Date(), sod = startOfDay(now), eod = endOfDay(now);
  const open = { $elemMatch: { actual: { $exists: false }, planned: { $lte: eod } } };
  const [leads, acts, users] = await Promise.all([
    Lead.find({ $or: ALLSETS.map((k) => ({ [k]: open })) }, "assignedTo d1Assigned d2Assigned d3Assigned fus d1Fus d2Fus d3Fus").lean(),
    LeadActivity.find({ at: { $gte: sod } }, "caller status at").lean(),
    Team.active(),
  ]);
  const show = new Map(users.map((u) => [leadCallerName(u).toLowerCase(), leadCallerName(u)])), R = {};
  const r = (n) => { const k = String(n || "").trim().toLowerCase(); return k ? (R[k] ||= { name: show.get(k) || String(n).trim(), done: 0, left: 0, connected: 0, last: null }) : null; };
  const everyone = new Set(users.filter((u) => u.role !== "admin").map((u) => leadCallerName(u).toLowerCase()).filter(Boolean));
  everyone.forEach((k) => r(k)); // every caller is on the board, even before their first task
  for (const l of leads)
    for (const set of ALLSETS)
      (l[set] || []).forEach((f, i, arr) => {
        if (f.actual || f.skipped || !f.planned || i >= planLen(cfg, set) || (i && !arr[i - 1].actual && !arr[i - 1].skipped) || new Date(f.planned) > eod) return;
        const x = r(setOwner(l, set) || l.assignedTo);
        if (x) x.left++;
      });
  for (const a of acts) {
    const x = r(a.caller);
    if (!x) continue;
    x.done++; if (a.status === ENROLLED) x.connected++;
    if (!x.last || a.at > x.last) x.last = a.at;
  }
  const rows = Object.values(R).map((x) => ({ ...x, total: x.done + x.left, pct: Math.round((x.done / (x.done + x.left || 1)) * 100) }))
    .filter((x) => x.total > 0 || everyone.has(x.name.toLowerCase()))
    .sort((a, b) => b.pct - a.pct || b.done - a.done || a.name.localeCompare(b.name));
  const done = rows.reduce((s, x) => s + x.done, 0), total = rows.reduce((s, x) => s + x.total, 0);
  const v = { at: now, rows, team: { done, total, pct: total ? Math.round((done / total) * 100) : 0 } };
  progCache = { at: Date.now(), v };
  return v;
}

// Light numbers for the app chooser card.
export async function stats(user) {
  const cfg = await getCfg(), now = new Date(), eod = endOfDay(now);
  const leads = await Lead.find(mineFilter(user), "assignedTo d1Assigned d2Assigned d3Assigned fus d1Fus d2Fus d3Fus").lean();
  const me = leadCallerName(user).toLowerCase();
  let due = 0, overdue = 0, unassigned = 0;
  for (const l of leads) {
    if (!l.assignedTo) unassigned++;
    ALLSETS.forEach((set) => (l[set] || []).forEach((f, i, arr) => {
      if (f.actual || f.skipped || !f.planned || i >= planLen(cfg, set) || (i && !arr[i - 1].actual && !arr[i - 1].skipped)) return;
      const who = (setOwner(l, set) || l.assignedTo || "").toLowerCase();
      if (!user.leadAdmin && who !== me) return;
      const p = dueAt(f, cfg);
      if (p <= eod) due++;
      if (overdueAfter(p, cfg) < now) overdue++;
    }));
  }
  return { due, overdue, unassigned };
}

// ---------------------------------------------------------------------------
// Background jobs (started once from server.js)
// ---------------------------------------------------------------------------
export function startJobs() {
  shareTick(); // catch up if the server was asleep at the daily share time
  slotTimesOnce().then(freshStartOnce).catch((e) => console.error("[leads] startup migration failed:", e.message));
  // the old demo feature is gone — sweep out any demo leads still left in the database
  Lead.deleteMany({ source: "demo" }).then(() => LeadActivity.deleteMany({ demo: true })).catch(() => {});
  // "Connected" -> "Already enrolled" on every saved call (one time)
  workingHoursOnce().then(renameConnectedOnce).then(mergeCallbackOnce).catch((e) => console.error("[leads] status rename failed:", e.message));
  // make existing leads match the plan saved in Settings (removes stray FU4+ that Settings no longer declares)
  getCfg().then(addStepsToExistingLeads).catch((e) => console.error("[leads] plan sync failed:", e.message));
  const timezone = process.env.TZ_NAME || "Asia/Kolkata";
  cron.schedule("55 23 * * *", () => snapshot().catch((e) => console.error("[leads] snapshot failed:", e.message)), { timezone }); // nightly snapshot, kept forever
  // the sheet import, write-back, daily share and WhatsApp retries run every minute — see startSheetJobs() in sheetSync.js
}


// ---------------------------------------------------------------------------
// Team performance (admins): "are they doing their work on time?"
// Every follow-up call has a deadline (its planned time). A task counts in a period when its deadline falls in it.
//   on time = done by the deadline (+ PERF_GRACE_MIN minutes of grace)   late = done after that
//   missed  = deadline passed and still not done                          to do = deadline not reached yet
//   due     = on time + late + missed        score = (on time + late/2) / due * 100
// ---------------------------------------------------------------------------
const GRACE = GRACE_MS;
const dayStart = (ymd) => U(new Date(ymd + "T00:00:00.000Z"));
const rating = (sc) => (sc == null ? "none" : sc >= 85 ? "excellent" : sc >= 70 ? "good" : sc >= 50 ? "fair" : "poor");
const sumRow = (x) => {
  const due = x.onTime + x.late + x.missed;
  const score = due ? Math.round(((x.onTime + x.late / 2) / due) * 100) : null;
  return { ...x, due, score, rating: rating(score), completed: due ? Math.round(((x.onTime + x.late) / due) * 100) : null };
};
async function perfRange(from, to, cfg, users, now) {
  const inR = { $elemMatch: { planned: { $gte: new Date(+from - 3 * 864e5), $lte: to } } }; // a call planned after hours / on a Sunday is due later, so look a little earlier
  const leads = await Lead.find({ $or: ALLSETS.map((k) => ({ [k]: inR })) }, "assignedTo d1Assigned d2Assigned d3Assigned fus d1Fus d2Fus d3Fus").lean();
  const show = new Map(users.map((u) => [leadCallerName(u).toLowerCase(), u])), R = {};
  const r = (n) => {
    const k = String(n || "").trim().toLowerCase();
    if (!k) return null;
    const u = show.get(k);
    return (R[k] ||= { name: u ? leadCallerName(u) : String(n).trim(), admin: u?.role === "admin", assigned: 0, onTime: 0, late: 0, missed: 0, todo: 0 });
  };
  users.filter((u) => u.role !== "admin").forEach((u) => r(leadCallerName(u)));
  for (const l of leads)
    for (const set of ALLSETS)
      (l[set] || []).forEach((f, i, arr) => {
        if (f.skipped || !f.planned || i >= planLen(cfg, set)) return;
        const p = dueAt(f, cfg); // judged against when it was really due (working hours), not the raw planned time
        if (p < from || p > to) return;
        if (!f.actual && i && !arr[i - 1].actual && !arr[i - 1].skipped) return; // not actionable yet (the call before it is still pending)
        const x = r(setOwner(l, set) || l.assignedTo);
        if (!x) return;
        x.assigned++;
        if (f.actual) (new Date(f.actual) <= +p + GRACE ? x.onTime++ : x.late++);
        else if (overdueAfter(p, cfg) < now) x.missed++;
        else x.todo++;
      });
  const rows = Object.values(R).map(sumRow).filter((x) => x.assigned > 0 || !x.admin)
    .sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || b.due - a.due || a.name.localeCompare(b.name));
  const t = sumRow(rows.reduce((s, x) => ({ assigned: s.assigned + x.assigned, onTime: s.onTime + x.onTime, late: s.late + x.late, missed: s.missed + x.missed, todo: s.todo + x.todo }), { assigned: 0, onTime: 0, late: 0, missed: 0, todo: 0 }));
  return { rows, team: t };
}
export async function performance(fromYmd, toYmd) {
  const ok = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v || "");
  const today = dateKey(new Date());
  if (!ok(fromYmd)) fromYmd = today;
  if (!ok(toYmd)) toYmd = fromYmd;
  if (toYmd < fromYmd) [fromYmd, toYmd] = [toYmd, fromYmd];
  const cfg = await getCfg(), now = new Date(), users = await Team.active();
  const from = dayStart(fromYmd), to = endOfDay(dayStart(toYmd));
  const span = Math.round((+to - +from + 1) / 864e5);
  const prevFrom = new Date(+from - span * 864e5), prevTo = new Date(+from - 1);
  const [cur, prev] = await Promise.all([perfRange(from, to, cfg, users, now), perfRange(prevFrom, prevTo, cfg, users, now)]);
  return { from: fromYmd, to: toYmd, today, inProgress: to >= now, at: now, graceMin: Math.floor(GRACE / 60000), ...cur, prev: prev.team };
}


// "Fresh start": close every call that was planned before today and is still not done, so nothing is "delayed".
// Closed calls count as passed, so each lead's next call (planned today or later) still comes up normally.
export async function clearDelayed() {
  const sod = startOfDay(new Date());
  let calls = 0;
  for (const set of ALLSETS) {
    const r = await Lead.updateMany(
      { [set]: { $elemMatch: { actual: null, skipped: { $ne: true }, fixed: { $ne: true }, planned: { $lt: sod } } } },
      { $set: { [`${set}.$[e].skipped`]: true } },
      { arrayFilters: [{ "e.actual": null, "e.skipped": { $ne: true }, "e.fixed": { $ne: true }, "e.planned": { $lt: sod } }] }
    );
    calls += r.modifiedCount || 0;
  }
  bustProgress();
  return { leads: calls };
}

// One time: the call status "Connected" was renamed "Already enrolled". Calls already saved, the call history and the saved
// Settings are renamed too, so reports and the follow-up rules keep working on the old data. Safe to run again (a flag marks it done).
// The Google Sheet's "Call Status" column is NOT rewritten in bulk (other automations may read it): from now on new calls write the new name.
export async function renameConnectedOnce() {
  const saved = (await LeadConfig.findById("main").lean())?.v || {};
  if (saved.enrolledRenameV1) return;
  for (const set of ALLSETS)
    await Lead.updateMany({ [set]: { $elemMatch: { status: "Connected" } } }, { $set: { [`${set}.$[e].status`]: ENROLLED } }, { arrayFilters: [{ "e.status": "Connected" }] });
  await Lead.updateMany({ callStatus: "Connected" }, { $set: { callStatus: ENROLLED } });
  await LeadActivity.updateMany({ status: "Connected" }, { $set: { status: ENROLLED } });
  const $set = { "v.enrolledRenameV1": new Date() }, cfg = await getCfg();
  for (const k of ["statuses", "retryStatuses", "closeStatuses"]) if (saved[k]) $set[`v.${k}`] = cfg[k];
  if (saved.aisensy) $set["v.aisensy.triggerStatus"] = cfg.aisensy.triggerStatus;
  await LeadConfig.findByIdAndUpdate("main", { $set }, { upsert: true });
  console.log("[leads] renamed the call status Connected -> Already enrolled");
}

// One time: "Callback" and "Call Later" meant the same, so only "Call Later" is kept. Saved calls (with their date and time), the call
// history and the saved Settings move to "Call Later". Safe to run again (a flag marks it done).
export async function mergeCallbackOnce() {
  const saved = (await LeadConfig.findById("main").lean())?.v || {};
  if (saved.callbackMergeV1) return;
  for (const set of ALLSETS)
    await Lead.updateMany({ [set]: { $elemMatch: { status: "Callback" } } }, { $set: { [`${set}.$[e].status`]: "Call Later" } }, { arrayFilters: [{ "e.status": "Callback" }] });
  await Lead.updateMany({ callStatus: "Callback" }, { $set: { callStatus: "Call Later" } });
  await LeadActivity.updateMany({ status: "Callback" }, { $set: { status: "Call Later" } });
  const $set = { "v.callbackMergeV1": new Date() }, cfg = await getCfg();
  for (const k of ["statuses", "retryStatuses", "closeStatuses"]) if (saved[k]) $set[`v.${k}`] = cfg[k];
  await LeadConfig.findByIdAndUpdate("main", { $set }, { upsert: true });
  console.log("[leads] merged the call status Callback into Call Later");
}

// One time: working hours become 09:30 – 19:00 (24-hour clock) and the retired auto-retry settings are dropped from the saved
// Settings. After this, admins can still change the hours in Settings; the flag keeps this from running again.
export async function workingHoursOnce() {
  const saved = (await LeadConfig.findById("main").lean())?.v || {};
  if (saved.hoursV2) return;
  await LeadConfig.findByIdAndUpdate("main", { $set: { "v.workStart": "09:30", "v.workEnd": "19:00", "v.hoursV2": new Date() }, $unset: { "v.retryStatuses": "", "v.retryHours": "" } }, { upsert: true });
  console.log("[leads] working hours set to 09:30 - 19:00; auto-retry settings removed");
}

// One-time "fresh start": the first time this version runs, close every old pending call so Delayed Follow-ups starts at 0.
// From then on, calls that are missed on a given day become "delayed" the next day as usual.
export async function freshStartOnce() {
  const saved = (await LeadConfig.findById("main").lean())?.v || {};
  if (saved.freshStartV2) return; // V2: the first version could miss calls whose "done" time was stored as empty
  const r = await clearDelayed();
  await LeadConfig.findByIdAndUpdate("main", { $set: { "v.freshStartV2": new Date() } }, { upsert: true });
  console.log(`[leads] fresh start: closed ${r.leads} old pending calls`);
}

// A caller was on leave: move the calls planned for one day and never made to another day, so they are not "Delayed".
// Only that caller's calls of that day. The time is 18:30, so none of them shows as overdue while the day is still running.
export const callerOf = (l, set) => String((set === "fus" ? "" : l[ownerField(set)]) || l.assignedTo || "").toLowerCase();
export function missedMoves(lead, caller, from, to) {
  const who = String(caller).toLowerCase(), a = +startOfDay(from), b = +endOfDay(from), at = new Date(+startOfDay(to) + 18.5 * 36e5), $set = {};
  for (const set of ALLSETS) {
    if (callerOf(lead, set) !== who) continue;
    (lead[set] || []).forEach((f, i) => {
      if (!f.planned || f.actual || f.skipped || +new Date(f.planned) < a || +new Date(f.planned) > b) return;
      $set[`${set}.${i}.planned`] = at;
      if (f.fixed) $set[`${set}.${i}.fixed`] = false;
    });
  }
  return $set;
}
const dayOfYmd = (v, what) => {
  const d = new Date(`${v}T12:00:00+05:30`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v)) || Number.isNaN(+d)) throw Object.assign(new Error(`${what}: pick a date`), { status: 400 });
  return d;
};
export async function moveMissed({ caller, from, to, preview }, by) {
  if (!String(caller || "").trim()) throw Object.assign(new Error("Pick the caller"), { status: 400 });
  const f = dayOfYmd(from, "Missed on"), t = dayOfYmd(to, "Move to");
  if (+startOfDay(f) >= +startOfDay()) throw Object.assign(new Error("Missed on: pick an earlier day"), { status: 400 });
  if (+startOfDay(t) < +startOfDay()) throw Object.assign(new Error("Move to: pick today or a later day"), { status: 400 });
  const inDay = { actual: null, skipped: { $ne: true }, planned: { $gte: startOfDay(f), $lte: endOfDay(f) } };
  const leads = await Lead.find({ $or: ALLSETS.map((s) => ({ [s]: { $elemMatch: inDay } })) }, `assignedTo d1Assigned d2Assigned d3Assigned ${ALLSETS.join(" ")}`).lean();
  const ops = [];
  let calls = 0;
  for (const l of leads) {
    const $set = missedMoves(l, caller, f, t), n = Object.keys($set).filter((k) => k.endsWith(".planned")).length;
    if (!n) continue;
    calls += n;
    ops.push({ updateOne: { filter: { _id: l._id }, update: { $set, $push: { trail: trailOp("edit", `${n} call(s) missed on ${from} moved to ${to} (by ${by})`, by) } } } });
  }
  if (!preview && ops.length) {
    for (let i = 0; i < ops.length; i += 500) await Lead.bulkWrite(ops.slice(i, i + 500));
    bustProgress();
  }
  return { leads: ops.length, calls, moved: !preview };
}

// ---------------------------------------------------------------------------
// "Share today's calls equally": every call still to be made today is dealt out evenly among the people who are working today.
// Someone who already holds their fair share keeps their calls; the extra calls (and those of people who are off today) move
// to whoever has the fewest. Leads an admin assigned by hand keep their caller (their calls still count towards that person's load).
// ---------------------------------------------------------------------------
export async function spreadToday(names) {
  const people = [...new Set((Array.isArray(names) ? names : []).map((n) => String(n || "").trim()).filter(Boolean))];
  if (!people.length) throw Object.assign(new Error("Tick at least one person who is working today"), { status: 400 });
  const cfg = await getCfg(), now = new Date(), sod = startOfDay(now), eod = endOfDay(now);
  const low = new Map(people.map((n) => [n.toLowerCase(), n])), load = new Map(people.map((n) => [n, 0]));
  const open = { $elemMatch: { actual: null, skipped: { $ne: true }, planned: { $gte: sod, $lte: eod } } };
  const leads = await Lead.find({ $or: ALLSETS.map((k) => ({ [k]: open })) }, "assignedTo d1Assigned d2Assigned d3Assigned locked fus d1Fus d2Fus d3Fus").lean();
  const units = [], fixed = [];
  for (const l of leads)
    for (const set of ALLSETS) {
      const hit = (l[set] || []).some((f, i, arr) => !f.actual && !f.skipped && f.planned && i < planLen(cfg, set) && new Date(f.planned) >= sod && new Date(f.planned) <= eod && (!i || arr[i - 1].actual || arr[i - 1].skipped));
      if (!hit) continue;
      const field = ownerField(set);
      const owner = (l[field] || l.assignedTo || "").trim();
      (set === "fus" && l.locked ? fixed : units).push({ l, set, field, owner });
    }
  for (const u of fixed) { const k = low.get(u.owner.toLowerCase()); if (k) load.set(k, load.get(k) + 1); }
  const total = units.length + fixed.filter((u) => low.has(u.owner.toLowerCase())).length, target = Math.ceil(total / people.length);
  const move = [];
  for (const u of units) { // keep calls with their current owner while that person is under their fair share
    const k = low.get(u.owner.toLowerCase());
    if (k && load.get(k) < target) { load.set(k, load.get(k) + 1); u.to = k; } else move.push(u);
  }
  for (const u of move) {
    const k = [...load.entries()].sort((a, b) => a[1] - b[1])[0][0];
    load.set(k, load.get(k) + 1); u.to = k;
  }
  const ops = []; let moved = 0;
  for (const u of units) {
    if (u.to.toLowerCase() === u.owner.toLowerCase()) continue;
    moved++;
    const by = u.set === "fus" ? { assignedBy: "auto", assignedAt: now } : { [`d${u.set[1]}By`]: "auto" };
    ops.push({ updateOne: { filter: { _id: u.l._id }, update: { $set: { [u.field]: u.to, ...by },
      $push: { trail: trailOp("assign", `${u.set === "fus" ? "" : `Day ${u.set[1]} calls `}${u.owner ? `moved from ${u.owner} to ${u.to}` : `assigned to ${u.to}`} (today's calls shared equally)`) } } } });
    if (ops.length >= 500) await Lead.bulkWrite(ops.splice(0));
  }
  if (ops.length) await Lead.bulkWrite(ops);
  bustProgress();
  return { total, moved, perPerson: Object.fromEntries(load) };
}

// ---------------------------------------------------------------------------
// Daily auto-share. Set once in Settings: who is in the team, what time, on/off. Every day at that time (and as soon as the
// server is awake if it missed it) today's calls are shared equally among the team minus anyone marked "off today".
// "Off today" clears itself at midnight. The same list also drives who receives new leads (Automatic assignment).
// ---------------------------------------------------------------------------
const dayKey = () => dateKey(new Date());
async function callerList() {
  const users = await Team.callers(), seen = new Set();
  return users.map(leadCallerName).filter((n) => n && !seen.has(n.toLowerCase()) && seen.add(n.toLowerCase())).sort((a, b) => a.localeCompare(b));
}
const canon = (arr, callers) => {
  const m = new Map(callers.map((c) => [c.toLowerCase(), c]));
  return [...new Set((Array.isArray(arr) ? arr : []).map((n) => m.get(String(n || "").trim().toLowerCase())).filter(Boolean))];
};
export async function getShare() {
  const cfg = await getCfg(), s = { ...DEF.share, ...cfg.share }, callers = await callerList();
  return { auto: !!s.auto, time: s.time || "09:00", callers, people: s.people ? canon(s.people, callers) : callers, off: s.offDate === dayKey() ? canon(s.off, callers) : [], lastRun: s.lastRun, lastResult: s.lastResult, today: dayKey() };
}
// keep "Automatic assignment" (new leads) in step: team members take part, people off today are not present
async function applyShareToAssign(st) {
  const cur = (await getCfg()).assign || DEF.assign, queues = { ...cur.queues };
  // keep each person's Share (the ratio set in Settings): this used to reset everybody to 1 every midnight
  const people = (k) => st.callers.map((name) => ({ name, on: st.people.includes(name), share: (queues[k]?.people || []).find((p) => p.name.toLowerCase() === name.toLowerCase())?.share || 1, present: !st.off.includes(name) }));
  for (const k of QUEUES) if (k === "new" || queues[k]?.mode === "auto") queues[k] = { mode: "auto", people: people(k) };
  await LeadConfig.findByIdAndUpdate("main", { $set: { "v.assign": cleanAssign({ ...cur, queues }) } }, { upsert: true });
}
export async function saveShare(b = {}) {
  const prev = await getShare(), callers = prev.callers;
  const next = {
    auto: b.auto === undefined ? prev.auto : !!b.auto,
    time: /^\d{2}:\d{2}$/.test(b.time || "") ? b.time : prev.time,
    people: b.people ? canon(b.people, callers) : prev.people,
    off: b.off ? canon(b.off, callers) : prev.off,
  };
  const cfg = await getCfg(), old = { ...DEF.share, ...cfg.share };
  await LeadConfig.findByIdAndUpdate("main", { $set: { "v.share": { ...old, ...next, offDate: dayKey() } } }, { upsert: true });
  await applyShareToAssign({ callers, ...next });
  if (b.runNow) await runShare();
  return getShare();
}
export async function runShare() {
  const st = await getShare(), working = st.people.filter((n) => !st.off.includes(n));
  if (!working.length) throw Object.assign(new Error("Nobody is in the team today — tick at least one person"), { status: 400 });
  const r = await spreadToday(working);
  await LeadConfig.findByIdAndUpdate("main", { $set: { "v.share.lastRun": dayKey(), "v.share.lastResult": { at: new Date(), moved: r.moved, total: r.total } } }, { upsert: true });
  console.log(`[leads] daily share: ${r.total} calls among ${working.length} people, ${r.moved} moved`);
  return r;
}
let shareBusy = false;
export async function shareTick() {
  if (shareBusy) return;
  shareBusy = true;
  try {
    const cfg = await getCfg(), s = { ...DEF.share, ...cfg.share }, now = new Date(), today = dateKey(now);
    if (s.offDate && s.offDate !== today) { // a new day: everyone is back
      await LeadConfig.findByIdAndUpdate("main", { $set: { "v.share.off": [], "v.share.offDate": today } }, { upsert: true });
      await applyShareToAssign(await getShare());
    }
    if (!s.auto || s.lastRun === today) return;
    const l = L(now), [h, m] = hm(s.time || "09:00");
    if (cfg.skipSunday && l.getUTCDay() === 0) return;
    if (l.getUTCHours() * 60 + l.getUTCMinutes() < h * 60 + m) return;
    const st = await getShare();
    if (!st.people.some((n) => !st.off.includes(n))) return;
    await runShare();
  } catch (e) { console.error("[leads] daily share failed:", e.message); }
  finally { shareBusy = false; }
}

// ---------------------------------------------------------------------------
// Assignment tracker (admin): how many leads each person was given, how far each one has got, and how those leads turned out.
// Stage counts and call numbers cover EVERY lead currently owned by the person; "inRange" counts leads assigned in the period.
// ---------------------------------------------------------------------------
export async function assignments(fromYmd, toYmd) {
  const ok = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v || "");
  const today = dateKey(new Date());
  if (!ok(toYmd)) toYmd = today;
  if (!ok(fromYmd)) fromYmd = toYmd;
  if (toYmd < fromYmd) [fromYmd, toYmd] = [toYmd, fromYmd];
  const from = dayStart(fromYmd), to = endOfDay(dayStart(toYmd)), now = new Date();
  const users = await Team.active(), cfg = await getCfg();
  const leads = await Lead.find({}, "assignedTo assignedAt assignedBy ts createdAt fus level").lean();

  const blank = (name, admin = false) => ({
    name, admin, total: 0, inRange: 0, today: 0, untouched: 0, noAnswer: 0, callback: 0, notInterested: 0, badNumber: 0, connected: 0,
    hot: 0, warm: 0, cold: 0, overdue: 0, stale: 0, firstCallMs: 0, firstCalls: 0, byAdmin: 0, byAuto: 0, bySheet: 0, spark: [],
  });
  const people = new Map();
  for (const u of users) { const n = leadCallerName(u); if (n) people.set(n.toLowerCase(), blank(n, u.role === "admin")); }
  const un = blank("Unassigned");
  const team = blank("Team");

  // last 14 days (ending at the "to" day) for the assignment trend
  const days = Array.from({ length: 14 }, (_, i) => dateKey(new Date(+dayStart(toYmd) - (13 - i) * 864e5)));
  const dayIdx = new Map(days.map((d, i) => [d, i]));
  const daily = days.map((date) => ({ date, assigned: 0 }));

  for (const l of leads) {
    const owner = (l.assignedTo || "").trim();
    let b = un;
    if (owner) { b = people.get(owner.toLowerCase()); if (!b) { b = blank(owner); people.set(owner.toLowerCase(), b); } }
    const at = new Date(l.assignedAt || l.ts || l.createdAt || now);
    const fus = l.fus || [], done = fus.filter((f) => f.actual);
    const st = new Set(done.map((f) => f.status));
    const stage = !done.length ? "untouched" : st.has(ENROLLED) ? "connected" : st.has("Not interested") ? "notInterested"
      : ["Invalid", "Wrong number", "Out of service"].some((x) => st.has(x)) ? "badNumber"
      : CALL_LATER.some((x) => st.has(x)) ? "callback" : "noAnswer";
    const next = fus.find((f) => !f.actual && !f.skipped && f.planned);
    for (const x of owner ? [b, team] : [b]) {
      x.total++; x[stage]++;
      if (/hot/i.test(l.level || "")) x.hot++; else if (/warm/i.test(l.level || "")) x.warm++; else if (/cold/i.test(l.level || "")) x.cold++;
      if (next && isOverdue(next, cfg, now)) x.overdue++;
      if (!done.length && now - at > 864e5) x.stale++;
      if (done.length) {
        const first = Math.min(...done.map((f) => +new Date(f.actual)));
        if (first >= +at) { x.firstCallMs += first - +at; x.firstCalls++; }
      }
      if (at >= from && at <= to) x.inRange++;
      if (dateKey(at) === today) x.today++;
      if (l.assignedBy === "auto") x.byAuto++; else if (l.assignedBy === "sheet") x.bySheet++; else if (owner) x.byAdmin++;
    }
    if (owner && dayIdx.has(dateKey(at))) { daily[dayIdx.get(dateKey(at))].assigned++; }
    if (owner) { const i = dayIdx.get(dateKey(at)); if (i !== undefined) { (b.spark = b.spark.length ? b.spark : Array(14).fill(0))[i]++; } }
  }
  const fin = (x) => {
    const contacted = x.total - x.untouched;
    return {
      ...x, contacted,
      contactPct: x.total ? Math.round((contacted / x.total) * 100) : null,
      connectPct: contacted ? Math.round((x.connected / contacted) * 100) : null,
      avgFirstCallH: x.firstCalls ? Math.round((x.firstCallMs / x.firstCalls / 36e5) * 10) / 10 : null,
      health: !x.total ? "idle" : x.overdue || x.stale ? "attention" : "good",
    };
  };
  const rows = [...people.values()].map(fin).sort((a, b) => b.inRange - a.inRange || b.total - a.total || a.name.localeCompare(b.name));
  return { from: fromYmd, to: toYmd, today, at: now, rows, team: fin(team), unassigned: fin(un), daily };
}

// ---------------------------------------------------------------------------
// TEAM HUB (admin): assignments + calls + on-time work + outcomes, per person, per DAY or per WEEK (Tuesday → Monday, the same week the
// Closer Performance page uses), with the period just before it for comparison.
//   assigned  leads handed to the person in the bucket        calls     calls logged in the bucket
//   enrolled  calls saved as "Already enrolled"               due / onTime / late / missed / todo  — the task scorecard, judged against the
//   real due time (working hours), so a call made when the day opened is never "late".
// ---------------------------------------------------------------------------
const ymdAdd = (ymd, n) => new Date(Date.UTC(+ymd.slice(0, 4), +ymd.slice(5, 7) - 1, +ymd.slice(8, 10) + n)).toISOString().slice(0, 10);
const ymdDiff = (a, b) => Math.round((Date.UTC(+b.slice(0, 4), +b.slice(5, 7) - 1, +b.slice(8, 10)) - Date.UTC(+a.slice(0, 4), +a.slice(5, 7) - 1, +a.slice(8, 10))) / 864e5);
const tuesdayOf = (ymd) => ymdAdd(ymd, -((new Date(ymd + "T00:00:00Z").getUTCDay() - 2 + 7) % 7));
const HUB_BLANK = () => ({ assigned: 0, calls: 0, enrolled: 0, onTime: 0, late: 0, missed: 0, todo: 0 });
const hubFin = (x) => {
  const due = x.onTime + x.late + x.missed, score = due ? Math.round(((x.onTime + x.late / 2) / due) * 100) : null;
  return { ...x, due, score, rating: rating(score), onTimePct: due ? Math.round((x.onTime / due) * 100) : null, enrolledPct: x.calls ? Math.round((x.enrolled / x.calls) * 100) : null };
};
const hubAdd = (a, b) => { for (const k of Object.keys(HUB_BLANK())) a[k] += b[k] || 0; return a; };

export async function teamHub(fromYmd, toYmd, gran = "day") {
  const ok = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v || "");
  const today = dateKey(new Date()), weekly = gran === "week";
  if (!ok(toYmd)) toYmd = today;
  if (!ok(fromYmd)) fromYmd = toYmd;
  if (toYmd < fromYmd) [fromYmd, toYmd] = [toYmd, fromYmd];
  if (weekly) { fromYmd = tuesdayOf(fromYmd); toYmd = ymdAdd(tuesdayOf(toYmd), 6); } // whole Tuesday → Monday weeks, so they can be compared fairly
  if (ymdDiff(fromYmd, toYmd) > 90) fromYmd = weekly ? tuesdayOf(ymdAdd(toYmd, -90)) : ymdAdd(toYmd, -90);
  const span = ymdDiff(fromYmd, toYmd) + 1, prevFromYmd = ymdAdd(fromYmd, -span), prevToYmd = ymdAdd(fromYmd, -1);
  const step = weekly ? 7 : 1, nB = Math.ceil(span / step);
  const buckets = Array.from({ length: nB }, (_, i) => { const a = ymdAdd(fromYmd, i * step); return { from: a, to: ymdAdd(a, step - 1), future: a > today }; });
  const bIndex = (ymd) => { if (ymd < fromYmd || ymd > toYmd) return -1; return Math.floor(ymdDiff(fromYmd, ymd) / step); };

  const cfg = await getCfg(), now = new Date(), users = await Team.active();
  const pFrom = dayStart(prevFromYmd), to = endOfDay(dayStart(toYmd)), from = dayStart(fromYmd);
  const [assigned, taskLeads, acts] = await Promise.all([
    Lead.find({ assignedTo: { $nin: [null, ""] }, $or: [{ assignedAt: { $gte: pFrom, $lte: to } }, { assignedAt: null, ts: { $gte: pFrom, $lte: to } }] }, "assignedTo assignedAt ts createdAt").lean(),
    Lead.find({ $or: ALLSETS.map((k) => ({ [k]: { $elemMatch: { planned: { $gte: new Date(+pFrom - 3 * 864e5), $lte: to } } } })) }, "assignedTo d1Assigned d2Assigned d3Assigned fus d1Fus d2Fus d3Fus").lean(),
    LeadActivity.find({ at: { $gte: pFrom, $lte: to } }, "caller status at").lean(),
  ]);

  const show = new Map(users.map((u) => [leadCallerName(u).toLowerCase(), u])), R = new Map();
  const person = (n) => {
    const k = String(n || "").trim().toLowerCase();
    if (!k) return null;
    if (!R.has(k)) { const u = show.get(k); R.set(k, { name: u ? leadCallerName(u) : String(n).trim(), admin: u?.role === "admin", cur: HUB_BLANK(), prev: HUB_BLANK(), series: buckets.map(() => HUB_BLANK()) }); }
    return R.get(k);
  };
  users.filter((u) => u.role !== "admin").forEach((u) => person(leadCallerName(u)));
  // add one event to the person: in the current period (and its bucket), or in the previous period
  const put = (p, ymd, field) => {
    if (!p) return;
    if (ymd >= fromYmd && ymd <= toYmd) { p.cur[field]++; p.series[bIndex(ymd)][field]++; }
    else if (ymd >= prevFromYmd && ymd <= prevToYmd) p.prev[field]++;
  };
  for (const l of assigned) put(person(l.assignedTo), dateKey(l.assignedAt || l.ts || l.createdAt), "assigned");
  const outcomes = {};
  for (const a of acts) {
    const p = person(a.caller), d = dateKey(a.at);
    put(p, d, "calls");
    if (a.status === ENROLLED) put(p, d, "enrolled");
    if (d >= fromYmd && d <= toYmd && a.status) outcomes[a.status] = (outcomes[a.status] || 0) + 1;
  }
  for (const l of taskLeads)
    for (const set of ALLSETS)
      (l[set] || []).forEach((f, i, arr) => {
        if (f.skipped || !f.planned || i >= planLen(cfg, set)) return;
        if (!f.actual && i && !arr[i - 1].actual && !arr[i - 1].skipped) return; // not actionable yet
        const due = dueAt(f, cfg), d = dateKey(due);
        const p = person(setOwner(l, set) || l.assignedTo);
        put(p, d, f.actual ? (new Date(f.actual) <= +due + GRACE ? "onTime" : "late") : overdueAfter(due, cfg) < now ? "missed" : "todo");
      });

  const rows = [...R.values()].map((p) => ({ name: p.name, admin: p.admin, total: hubFin(p.cur), prev: hubFin(p.prev), series: p.series.map(hubFin) }))
    .filter((r) => !r.admin || r.total.assigned || r.total.calls || r.total.due || r.prev.calls || r.prev.assigned)
    .sort((a, b) => b.total.calls - a.total.calls || b.total.assigned - a.total.assigned || a.name.localeCompare(b.name));
  const sum = (pick) => rows.reduce((s, r) => hubAdd(s, pick(r)), HUB_BLANK());
  return {
    from: fromYmd, to: toYmd, today, gran: weekly ? "week" : "day", at: now, inProgress: toYmd >= today,
    prevFrom: prevFromYmd, prevTo: prevToYmd, buckets, graceMin: Math.floor(GRACE / 60000), hours: hoursOf(cfg),
    rows, outcomes,
    team: { total: hubFin(sum((r) => r.total)), prev: hubFin(sum((r) => r.prev)), series: buckets.map((_, i) => hubFin(sum((r) => r.series[i]))) },
  };
}
