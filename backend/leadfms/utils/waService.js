import { Lead, WaMessage } from "../models/Lead.js";
import * as S from "./leadService.js";
import { buildBody, cleanKey, destinationFor, firstName, isTmrWorkshop, postCampaign, tmrParams, welcomeParams } from "./aisensy.js";
import { env } from "../env.js";

// "We just connected" WhatsApp, sent through AiSensy the first time a lead's call is saved as Connected.
//   • The API key lives ONLY in the server's environment (AISENSY_API_KEY) — never in the database or the browser.
//   • Everything else (on/off, campaign name, workshop start, community link) is in Settings → WhatsApp.
//   • One welcome per lead: the lead is "claimed" atomically before sending, so two quick saves can't send twice;
//     if the send fails the claim is released so the next Connected save (or the admin's Resend) tries again.
//   • Every attempt — sent, failed or skipped — is written to the WhatsApp log (Settings), and sent ones to the lead's history.

const AI_DEF = { enabled: false, trigger: "status", campaignName: "", triggerStatus: "Connected", startText: "", communityLink: "", onlyPaid: false };
// trigger: "status" = when a caller saves the call as triggerStatus (default)  ·  "arrival" = the moment a new lead comes in
export const aiCfg = (cfg) => ({ ...AI_DEF, ...(cfg?.aisensy || {}) });

const fail = (msg, status = 400) => Object.assign(new Error(msg), { status });
const clip = (v, n) => String(v ?? "").trim().slice(0, n);

// validate what the admin saved in Settings
export function cleanAisensy(a = {}) {
  const out = {
    enabled: !!a.enabled, trigger: a.trigger === "arrival" ? "arrival" : "status", campaignName: clip(a.campaignName, 80), triggerStatus: clip(a.triggerStatus, 40) || "Connected",
    startText: clip(a.startText, 120), communityLink: clip(a.communityLink, 300), onlyPaid: false, // "only paid leads" went away with Razorpay: an old saved "on" would silently block every welcome
  };
  out.d1 = cleanD1(a.d1);
  out.d2 = cleanD2(a.d2);
  out.tmr = cleanTmr(a.tmr);
  if (out.communityLink && !/^https?:\/\/\S+$/i.test(out.communityLink)) throw fail("The community / Zoom link must start with https://");
  if (out.enabled && !out.campaignName) throw fail("Enter the AiSensy campaign name before turning the WhatsApp message on");
  return out;
}

export const keyIsSet = () => !!cleanKey(env.aisensyKey());
// What is still missing before a welcome can go out — shown in Settings so a silent "not working" is never a mystery.
export function problems(cfg) {
  const a = aiCfg(cfg), out = [];
  if (!keyIsSet()) out.push("AISENSY_API_KEY is not set on the server (Render → Environment), then redeploy");
  if (!a.enabled) out.push("“Send the welcome message automatically” is switched off");
  if (!a.campaignName) out.push("AiSensy campaign name is empty");
  if (!a.communityLink) out.push("Default community / Zoom link is empty (leads with their own “WhatsApp Link” in the sheet still work; others are skipped)");
  if (!a.startText) out.push("Workshop start date & time is empty (each lead’s own UTW Date is used instead — leads without one are skipped)");
  return out;
}
export const waLog = (limit = 100) => WaMessage.find().sort({ at: -1 }).limit(limit).lean();
const record = (v) => WaMessage.create({ at: new Date(), ...v }).catch((e) => console.error("[whatsapp] log failed:", e.message));

// A 401/403 means AiSensy itself rejected the API key: retrying every minute cannot fix it and only fills the log.
// So after one rejection every background retry pauses for 10 minutes; a successful send (or test) clears the pause.
let keyRejectedAt = 0;
const KEY_PAUSE_MS = 10 * 60_000;
const keyPaused = () => keyRejectedAt && Date.now() - keyRejectedAt < KEY_PAUSE_MS;
const KEY_HELP = "AiSensy rejected the API key (HTTP 401). The key on the server is wrong, expired or was regenerated. Fix: AiSensy → Manage → API Key → copy the key → Render → Environment → AISENSY_API_KEY (no quotes, no spaces) → save and redeploy.";

// shared by the real welcome and the "send a test" button
async function deliver({ a, phone, name, params }) {
  const key = cleanKey(env.aisensyKey());
  if (!key) return { ok: false, error: "AISENSY_API_KEY is not set on the server (add it in Render → Environment)" };
  if (!a.campaignName) return { ok: false, error: "No AiSensy campaign name in Settings" };
  const r = await postCampaign(buildBody({ apiKey: key, campaignName: a.campaignName, phone, name, params, tags: ["lead-fms"], media: a.media }));
  if (r.ok) { keyRejectedAt = 0; return { ok: true, response: r.body }; }
  if (r.status === 401 || r.status === 403) { keyRejectedAt = Date.now(); return { ok: false, authFailed: true, error: `${KEY_HELP} (AiSensy said: ${r.body})` }; }
  if (r.status === 400 && /campaign/i.test(r.body)) return { ok: false, error: `AiSensy said (HTTP 400): ${r.body} — the campaign name in Settings must match a LIVE API campaign in AiSensy exactly (same spelling, same case).` };
  return { ok: false, error: `AiSensy said (HTTP ${r.status || "—"}): ${r.body}` };
}

// callerName = who the lead is talking to ({{2}} in the template)
// force = an admin pressed "Resend" — ignores "already sent" and the on/off switch
// quiet = a background retry: skips are not written to the log again (only real sends and failures are)
export async function sendWelcome(leadId, { callerName = "", by = "System", force = false, quiet = false } = {}) {
  const a = aiCfg(await S.getCfg());
  if (!force && !a.enabled) return { status: "skipped", reason: "WhatsApp message is switched off in Settings" };
  const lead = await Lead.findById(leadId);
  if (!lead) throw fail("Lead not found", 404);
  const base = { kind: "welcome", leadId: String(lead._id), leadKey: lead.key, name: lead.name, phone: lead.phone, campaign: a.campaignName, by };
  const skip = async (reason) => { if (!quiet) await record({ ...base, status: "skipped", error: reason }); return { status: "skipped", reason }; };

  if (!force && tmrHandles(lead, a)) { // a Tarot Mastery Retreat lead gets the retreat message (sendTmr) instead of the generic welcome
    await Lead.updateOne({ _id: lead._id }, { $unset: { waPendingAt: 1 } });
    return { status: "skipped", reason: "Tarot Mastery Retreat lead — gets the retreat message instead" };
  }
  if (!force && lead.waWelcomeAt) return { status: "skipped", reason: "Already sent to this lead" };
  // an unassigned lead still gets the message — signed by the team instead of silently never being sent
  const params = welcomeParams({ name: lead.name, caller: callerName || lead.assignedTo || "My Soul School team", start: a.startText || lead.utwDate, link: /^https?:\/\/\S+$/i.test(lead.waLink || "") ? lead.waLink.trim() : a.communityLink });
  if (params.some((p) => !p)) return skip("Skipped — needs a workshop start date & time (Settings, or the lead\u2019s UTW / start date) and a community link (the lead\u2019s “WhatsApp Link” in the sheet, or the default in Settings)");
  if (destinationFor(lead.phone).length < 11) return skip("Skipped — this lead has no valid phone number");

  // claim: only one request may send for this lead
  const before = lead.waWelcomeAt || null;
  const claimed = await Lead.findOneAndUpdate(force ? { _id: lead._id } : { _id: lead._id, waWelcomeAt: null }, { $set: { waWelcomeAt: new Date() } });
  if (!claimed) return { status: "skipped", reason: "Already sent to this lead" };

  const r = await deliver({ a, phone: lead.phone, name: lead.name, params });
  if (r.ok) {
    await record({ ...base, status: "sent", params, response: r.response });
    await Lead.updateOne({ _id: lead._id }, { $unset: { waPendingAt: 1, waTriedAt: 1 }, $set: { waTries: 0, msgSent: sentStamp(), sheetDirty: true }, $push: { trail: S.trailOp("whatsapp", `Welcome WhatsApp sent via AiSensy (by ${by})`, "AiSensy") } });
    return { status: "sent" };
  }
  // release the claim, remember the attempt: the background job tries again (see retryPending)
  await Lead.updateOne({ _id: lead._id }, { ...(before ? { $set: { waWelcomeAt: before } } : { $unset: { waWelcomeAt: 1 } }), ...(r.authFailed ? {} : { $inc: { waTries: 1 } }) });
  await Lead.updateOne({ _id: lead._id }, { $set: { waTriedAt: new Date() }, $push: { trail: S.trailOp("whatsapp", `Welcome WhatsApp could not be sent: ${r.error}`, "AiSensy") } });
  await record({ ...base, status: "failed", params, error: r.error });
  return { status: "failed", reason: r.error };
}

// ---- sending one at a time -------------------------------------------------------------------------------------------
// AiSensy rate-limits bursts (a 50-row paste would fire 50 requests at once), so welcomes go out one after another.
let chain = Promise.resolve();
const enqueue = (fn) => { const run = chain.then(fn, fn); chain = run.then(() => wait(400), () => wait(400)); return run; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// A welcome is DUE for this lead (trigger fired). It is remembered as pending, so if AiSensy is down for a minute or a
// setting is still missing, the background job sends it later — for up to 24 hours — instead of it being lost.
export async function triggerWelcome(leadId, opts = {}) {
  // The welcome says "workshop starts <date>". Once the workshop is running that is the wrong message, so on the Day 2 date a newly
  // connected lead gets the Day 2 invitation + replay instead, and on the Day 3 date the Day 3 live message (each has its own
  // once-per-lead flag, date window and cutoff — see sendDay1 / sendDay2). An admin's Resend (force) still sends the plain welcome.
  if (!opts.force) {
    const cfg = await S.getCfg(), w = await Lead.findById(leadId).select("workshop").lean();
    if (w && tmrHandles(w, aiCfg(cfg))) return { status: "skipped", reason: "Tarot Mastery Retreat lead — gets the retreat message instead" };
    const phase = phaseFor(cfg);
    if (phase === "day2") return enqueue(() => sendDay1(leadId, { callerName: opts.callerName, by: opts.by }));
    if (phase === "day3") return enqueue(() => sendDay2(leadId, { callerName: opts.callerName, by: opts.by }));
  }
  await Lead.updateOne({ _id: leadId, waWelcomeAt: null }, { $set: { waPendingAt: new Date(), waTries: 0 }, $unset: { waTriedAt: 1 } });
  return enqueue(() => sendWelcome(leadId, opts));
}
// fire-and-forget: never slows the caller down and never throws
export const welcomeSoon = (leadId, opts) => triggerWelcome(leadId, opts).catch((e) => console.error("[whatsapp] welcome failed:", e.message));

// "As soon as a new lead arrives" mode (Settings → WhatsApp → Send when)
export async function arrivalWelcome(leadId, owner = "") {
  try {
    const a = aiCfg(await S.getCfg());
    if (a.enabled && a.trigger === "arrival") await welcomeSoon(leadId, { callerName: owner, by: "System" });
  } catch (e) { console.error("[whatsapp] arrival welcome failed:", e.message); }
}

// "Sent 15/11/2026 18:30" (India time) — written into the sheet's Msg Sent column
const sentStamp = () => { const d = S.L(new Date()), p = (n) => String(n).padStart(2, "0"); return `Sent ${p(d.getUTCDate())}/${p(d.getUTCMonth() + 1)}/${d.getUTCFullYear()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`; };
const MAX_TRIES = 5, WINDOW_MS = 24 * 36e5;
// every minute: send the welcomes that are due but not delivered yet (failed send, missing setting that is now filled in)
export async function retryPending() {
  const a = aiCfg(await S.getCfg());
  if (!a.enabled || keyPaused()) return { retried: 0 };
  const now = Date.now();
  const due = await Lead.find({ waWelcomeAt: null, waPendingAt: { $gt: new Date(now - WINDOW_MS) }, waTries: { $lt: MAX_TRIES } }).limit(20);
  let retried = 0;
  for (const l of due) {
    // wait longer after each failure: 1, 2, 4, 8 minutes
    if (l.waTriedAt && now - +l.waTriedAt < 60_000 * 2 ** Math.max(0, (l.waTries || 1) - 1)) continue;
    retried++;
    await enqueue(() => sendWelcome(l._id, { callerName: l.assignedTo, by: "System (retry)", quiet: true })).catch((e) => console.error("[whatsapp] retry failed:", e.message));
  }
  return { retried };
}

// Settings → "Send a test": same template and campaign, to any number, no lead involved
export async function sendTest({ phone, name = "Test", callerName = "Team", by = "Admin" }) {
  const a = aiCfg(await S.getCfg());
  const params = welcomeParams({ name, caller: callerName, start: a.startText || "Test date & time", link: a.communityLink || "https://example.com" });
  const base = { kind: "test", name, phone: String(phone || ""), campaign: a.campaignName, by };
  if (String(phone || "").replace(/\D/g, "").length < 10) throw fail("Enter the phone number to send the test to");
  const r = await deliver({ a, phone, name, params });
  await record({ ...base, status: r.ok ? "sent" : "failed", params, response: r.response, error: r.error });
  return r.ok ? { status: "sent" } : { status: "failed", reason: r.error };
}

// ---- Day 1 call connected -> "Day 2 invitation + replay" WhatsApp (template ut_utw_day2_invt_oncall_replay) -------------
//   • Fires when a call in the Day 1 attendee track (d1Fus) is saved as Connected. Once per lead (waD1At, separate from the welcome flag).
//   • The approved template says "today at 4:00 PM" twice, so it is only sent ON the Day 2 date (Settings) and BEFORE the cutoff time.
//     Outside that window nothing is sent and the reason is logged — a message that says "today" on the wrong day is worse than none.
//   • 4 variables, in order: {{1}} first name · {{2}} caller · {{3}} Day 1 recording link · {{4}} Day 2 joining link.
const D1_DEF = { enabled: false, campaignName: "", day2Date: "", cutoff: "16:00", recordingLink: "", joinLink: "" };
export const d1Cfg = (cfg) => ({ ...D1_DEF, ...(cfg?.aisensy?.d1 || {}) });
const URL_OK = /^https?:\/\/\S+$/i;
export function cleanD1(d = {}) {
  const out = { enabled: !!d.enabled, campaignName: clip(d.campaignName, 80), day2Date: clip(d.day2Date, 10), cutoff: clip(d.cutoff, 5) || "16:00", recordingLink: clip(d.recordingLink, 300), joinLink: clip(d.joinLink, 300) };
  if (out.day2Date && !/^\d{4}-\d{2}-\d{2}$/.test(out.day2Date)) throw fail("Day 2 date must be a valid date");
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(out.cutoff)) throw fail("Cutoff time must look like 16:00");
  for (const [k, label] of [["recordingLink", "Day 1 recording link"], ["joinLink", "Day 2 joining link"]]) if (out[k] && !URL_OK.test(out[k])) throw fail(`${label} must start with https://`);
  if (out.enabled && !out.campaignName) throw fail("Enter the AiSensy campaign name for the Day 1 message before turning it on");
  return out;
}
export function d1Problems(cfg) {
  const d = d1Cfg(cfg), out = [];
  if (!d.enabled) out.push("Day 1 message is switched off");
  if (!d.campaignName) out.push("Day 1 AiSensy campaign name is empty");
  if (!d.day2Date) out.push("Day 2 date is not set — nothing is sent until it is");
  if (!d.recordingLink) out.push("Day 1 recording link is empty");
  if (!d.joinLink) out.push("Day 2 joining link is empty");
  return out;
}
export const d1Params = ({ name, caller, d }) => [firstName(name), String(caller || "").trim(), d.recordingLink, d.joinLink];
// India date + time right now, for the "is it Day 2 and before the cutoff" check
const istNow = (now = new Date()) => { const x = S.L(now), p = (n) => String(n).padStart(2, "0"); return { date: x.toISOString().slice(0, 10), hhmm: `${p(x.getUTCHours())}:${p(x.getUTCMinutes())}` }; };

// Which message a freshly connected lead should get today (India date): "welcome" | "day2" | "day3"
export function phaseFor(cfg, now = new Date()) {
  const a = aiCfg(cfg), t = istNow(now), d1 = d1Cfg({ aisensy: a }), d2 = d2Cfg({ aisensy: a });
  if (d1.enabled && d1.day2Date && t.date === d1.day2Date) return "day2";
  if (d2.enabled && d2.day3Date && t.date === d2.day3Date) return "day3";
  return "welcome";
}

export async function sendDay1(leadId, { callerName = "", by = "System", force = false, now = new Date() } = {}) {
  const a = aiCfg(await S.getCfg()), d = d1Cfg({ aisensy: a });
  if (!force && !d.enabled) return { status: "skipped", reason: "Day 1 WhatsApp message is switched off in Settings" };
  const lead = await Lead.findById(leadId);
  if (!lead) throw fail("Lead not found", 404);
  const base = { kind: "day1", leadId: String(lead._id), leadKey: lead.key, name: lead.name, phone: lead.phone, campaign: d.campaignName, by };
  const skip = async (reason) => {
    await record({ ...base, status: "skipped", error: reason });
    // also on the lead's own history, so the admin / caller can see WHY this person got nothing
    await Lead.updateOne({ _id: lead._id }, { $push: { trail: S.trailOp("whatsapp", `Day 2 invitation WhatsApp not sent — ${String(reason).replace(/^Skipped — /, "")}`, "AiSensy") } }).catch(() => {});
    return { status: "skipped", reason };
  };

  if (!force && lead.waD1At) return { status: "skipped", reason: "Day 1 message already sent to this lead" };
  if (!force) {
    const t = istNow(now);
    if (!d.day2Date) return skip("Skipped — set the Day 2 date in Settings (the message says “today”, so it only goes out on Day 2)");
    if (t.date !== d.day2Date) return skip(`Skipped — today is not the Day 2 date (${d.day2Date}); the message says “today at 4:00 PM”`);
    if (t.hhmm >= d.cutoff) return skip(`Skipped — connected after ${d.cutoff}; the recording link expires at 4:00 PM today`);
  }
  const params = d1Params({ name: lead.name, caller: callerName || lead.assignedTo || "My Soul School team", d });
  if (params.some((p) => !p)) return skip("Skipped — the Day 1 recording link and the Day 2 joining link must both be set in Settings");
  if (destinationFor(lead.phone).length < 11) return skip("Skipped — this lead has no valid phone number");

  const before = lead.waD1At || null;
  const claimed = await Lead.findOneAndUpdate(force ? { _id: lead._id } : { _id: lead._id, waD1At: null }, { $set: { waD1At: new Date() } });
  if (!claimed) return { status: "skipped", reason: "Day 1 message already sent to this lead" };

  const r = await deliver({ a: { campaignName: d.campaignName }, phone: lead.phone, name: lead.name, params });
  if (r.ok) {
    await record({ ...base, status: "sent", params, response: r.response });
    await Lead.updateOne({ _id: lead._id }, { $push: { trail: S.trailOp("whatsapp", `Day 2 invitation + replay WhatsApp sent via AiSensy (by ${by})`, "AiSensy") } });
    return { status: "sent" };
  }
  // release the claim; no automatic retry — after the cutoff a late message would be wrong. An admin can press Resend.
  await Lead.updateOne({ _id: lead._id }, { ...(before ? { $set: { waD1At: before } } : { $unset: { waD1At: 1 } }), $push: { trail: S.trailOp("whatsapp", `Day 2 invitation WhatsApp could not be sent: ${r.error}`, "AiSensy") } });
  await record({ ...base, status: "failed", params, error: r.error });
  return { status: "failed", reason: r.error };
}
// "Connected" for THIS launch only: the call was made on the day before the message date (India time) or later.
// Without this, everyone ever marked Connected in an earlier launch is picked up too.
const connectedSince = (date) => ({ $elemMatch: { status: "Connected", actual: { $gte: new Date(+new Date(`${date}T00:00:00+05:30`) - 864e5) } } });
// Catch-up: callers saved Day 1 calls as Connected BEFORE the settings were ready (or the message was off), so those leads got nothing.
// This queues the message for every lead whose Day 1 call is already Connected and who has not received it. The date / cutoff
// rules still apply, so nothing goes out on the wrong day — if the window is closed the admin is told why and nothing is queued.
export async function catchUpDay1({ by = "Admin", now = new Date() } = {}) {
  const d = d1Cfg({ aisensy: aiCfg(await S.getCfg()) }), t = istNow(now);
  if (!d.enabled) throw fail("Switch the Day 1 message on and press Save settings first");
  if (!d.campaignName || !d.recordingLink || !d.joinLink) throw fail("Fill the campaign name, recording link and joining link, then press Save settings first");
  if (!d.day2Date) throw fail("Set the Day 2 date and press Save settings first");
  if (t.date !== d.day2Date) throw fail(`Today is not the Day 2 date (${d.day2Date}). The message says “today at 4:00 PM”, so it can only be sent on that day`);
  if (t.hhmm >= d.cutoff) throw fail(`It is already past ${d.cutoff}, so the recording link has expired and nothing is sent`);
  const leads = await Lead.find({ d1Fus: connectedSince(d.day2Date), waD1At: null }).select("_id d1Assigned assignedTo").limit(3000).lean();
  for (const l of leads) day1Soon(l._id, { callerName: l.d1Assigned || l.assignedTo || "", by });
  return { queued: leads.length };
}
export const triggerDay1 = (leadId, opts = {}) => enqueue(() => sendDay1(leadId, opts));
// fire-and-forget: never slows the caller down and never throws
export const day1Soon = (leadId, opts) => triggerDay1(leadId, opts).catch((e) => console.error("[whatsapp] day1 failed:", e.message));

// Settings -> "Send a Day 1 test": same campaign and variables, to any number, no lead involved, no date window
export async function sendTestDay1({ phone, name = "Test", callerName = "Team", by = "Admin" }) {
  const d = d1Cfg({ aisensy: aiCfg(await S.getCfg()) });
  const params = d1Params({ name, caller: callerName, d: { recordingLink: d.recordingLink || "https://example.com/replay", joinLink: d.joinLink || "https://example.com/zoom" } });
  const base = { kind: "day1-test", name, phone: String(phone || ""), campaign: d.campaignName, by };
  if (String(phone || "").replace(/\D/g, "").length < 10) throw fail("Enter the phone number to send the test to");
  const r = await deliver({ a: { campaignName: d.campaignName }, phone, name, params });
  await record({ ...base, status: r.ok ? "sent" : "failed", params, response: r.response, error: r.error });
  return r.ok ? { status: "sent" } : { status: "failed", reason: r.error };
}

// ---- Day 2 call connected -> "Day 3 is live, join now" WhatsApp (template ut_utw_day3_live_ft) ------------------------
//   • Fires when a call in the Day 2 attendee track (d2Fus) is saved as Connected. Once per lead per Day 3 date (waD2At).
//   • The template says "Day 3 … has started … join now", so it is only sent ON the Day 3 date (Settings) and INSIDE the
//     live window (from → cutoff). Outside it nothing is sent and the reason is logged.
//   • 2 variables: {{1}} first name · {{2}} the "Join Session:" line (text or link, set in Settings).
//   • The template has an image header: its URL (Settings) is sent as the campaign media. The "Joining Link" button is
//     whatever the AiSensy campaign has on it.
const D2_DEF = { enabled: false, campaignName: "", preCampaignName: "", day3Date: "", from: "16:00", cutoff: "18:00", sessionText: "", mediaUrl: "" };
// preCampaignName = the "Day 3 is today at 4:00 PM" reminder: "Hi {{1}}, your registration for Day 3 … is confirmed … today at 4:00 PM … Zoom Link: link.mleen.in/zoomutw".
//   It has exactly ONE variable ({{1}} first name) — the Zoom link is fixed text inside the template. Sending any other number of params makes WhatsApp answer "Parameter is invalid".
//   Used on the Day 3 date BEFORE the live window opens.
export const d2Cfg = (cfg) => ({ ...D2_DEF, ...(cfg?.aisensy?.d2 || {}) });
export function cleanD2(d = {}) {
  const out = { enabled: !!d.enabled, campaignName: clip(d.campaignName, 80), preCampaignName: clip(d.preCampaignName, 80), day3Date: clip(d.day3Date, 10), from: clip(d.from, 5) || "16:00", cutoff: clip(d.cutoff, 5) || "18:00", sessionText: clip(d.sessionText, 300), mediaUrl: clip(d.mediaUrl, 400) };
  if (out.day3Date && !/^\d{4}-\d{2}-\d{2}$/.test(out.day3Date)) throw fail("Day 3 date must be a valid date");
  for (const [k, label] of [["from", "Start time"], ["cutoff", "Stop time"]]) if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(out[k])) throw fail(`${label} must look like 16:00`);
  if (out.from >= out.cutoff) throw fail("The Day 3 stop time must be later than the start time");
  if (out.mediaUrl && !URL_OK.test(out.mediaUrl)) throw fail("The header image link must start with https://");
  if (out.enabled && !out.campaignName) throw fail("Enter the AiSensy campaign name for the Day 3 live message before turning it on");
  return out;
}
export function d2Problems(cfg) {
  const d = d2Cfg(cfg), out = [];
  if (!d.enabled) out.push("Day 3 live message is switched off");
  if (!d.campaignName) out.push("Day 3 AiSensy campaign name is empty");
  if (!d.day3Date) out.push("Day 3 date is not set — nothing is sent until it is");
  if (!d.sessionText) out.push("“Join Session” text / link ({{2}}) is empty");
  if (!d.preCampaignName) out.push(`Day 3 reminder campaign name is empty — calls connected before ${d.from} send nothing`);
  return out;
}
export const d2Params = ({ name, d }) => [firstName(name), d.sessionText];
export const d2PreParams = ({ name }) => [firstName(name)];
// The Day 3 reminder template may have no {{1}} at all ("Hi dear," typed into it). AiSensy then refuses the name with
// "Template params does not match the campaign", so the same message is sent once more without any value.
const PARAM_MISMATCH = /Template params does not match/i;
async function deliverReminder({ campaignName, phone, name, params }) {
  const r = await deliver({ a: { campaignName }, phone, name, params });
  if (r.ok || !PARAM_MISMATCH.test(r.error || "")) return { ...r, params };
  return { ...(await deliver({ a: { campaignName }, phone, name, params: [] })), params: [] };
}
const d2Media = (d) => (d.mediaUrl ? { url: d.mediaUrl, filename: "day3-live" } : undefined);

// "Already sent" counts for THIS launch only: a returning lead who got it on an earlier Day 3 must get it again.
export const day2Sent = (lead, d) => !!lead?.waD2At && (!d.day3Date || istNow(lead.waD2At).date >= d.day3Date);
const day2Unsent = (d) => (d.day3Date ? [{ waD2At: null }, { waD2At: { $lt: new Date(`${d.day3Date}T00:00:00+05:30`) } }] : [{ waD2At: null }]);

export async function sendDay2(leadId, { callerName = "", by = "System", force = false, now = new Date() } = {}) {
  const a = aiCfg(await S.getCfg()), d = d2Cfg({ aisensy: a });
  if (!force && !d.enabled) return { status: "skipped", reason: "Day 3 live WhatsApp message is switched off in Settings" };
  const lead = await Lead.findById(leadId);
  if (!lead) throw fail("Lead not found", 404);
  // before the live window opens, a lead gets the "Day 3 is today at 4:00 PM" reminder (if its campaign is set); from the start time on, the "Day 3 has started" message
  const pre = !!d.preCampaignName && istNow(now).hhmm < d.from;
  const base = { kind: "day2", leadId: String(lead._id), leadKey: lead.key, name: lead.name, phone: lead.phone, campaign: pre ? d.preCampaignName : d.campaignName, by };
  const skip = async (reason) => {
    await record({ ...base, status: "skipped", error: reason });
    await Lead.updateOne({ _id: lead._id }, { $push: { trail: S.trailOp("whatsapp", `Day 3 live WhatsApp not sent — ${String(reason).replace(/^Skipped — /, "")}`, "AiSensy") } }).catch(() => {});
    return { status: "skipped", reason };
  };

  if (!force && day2Sent(lead, d)) return { status: "skipped", reason: "Day 3 live message already sent to this lead" };
  if (!force) {
    const t = istNow(now);
    if (!d.day3Date) return skip("Skipped — set the Day 3 date in Settings (the message says Day 3 “has started”, so it only goes out on Day 3)");
    if (t.date !== d.day3Date) return skip(`Skipped — today is not the Day 3 date (${d.day3Date}); the message says Day 3 has started`);
    if (t.hhmm < d.from && !pre) return skip(`Skipped — the Day 3 reminder campaign name is empty in Settings, so nothing is sent before ${d.from}`);
    if (t.hhmm >= d.cutoff) return skip(`Skipped — connected after ${d.cutoff}; the Day 3 session is over`);
  }
  const params = pre ? d2PreParams({ name: lead.name }) : d2Params({ name: lead.name, d });
  if (params.some((p) => !p)) return skip(pre ? "Skipped — the lead has no name to put in the Day 3 reminder" : "Skipped — the “Join Session” text / link must be set in Settings");
  if (destinationFor(lead.phone).length < 11) return skip("Skipped — this lead has no valid phone number");

  const before = lead.waD2At || null;
  const claimed = await Lead.findOneAndUpdate(force ? { _id: lead._id } : { _id: lead._id, $or: day2Unsent(d) }, { $set: { waD2At: now } });
  if (!claimed) return { status: "skipped", reason: "Day 3 live message already sent to this lead" };

  const r = pre
    ? await deliverReminder({ campaignName: d.preCampaignName, phone: lead.phone, name: lead.name, params })
    : await deliver({ a: { campaignName: d.campaignName, media: d2Media(d) }, phone: lead.phone, name: lead.name, params });
  if (r.ok) {
    await record({ ...base, status: "sent", params, response: r.response });
    await Lead.updateOne({ _id: lead._id }, { $push: { trail: S.trailOp("whatsapp", `${pre ? "Day 3 reminder (today at 4 PM)" : "Day 3 live"} WhatsApp sent via AiSensy (by ${by})`, "AiSensy") } });
    return { status: "sent" };
  }
  await Lead.updateOne({ _id: lead._id }, { ...(before ? { $set: { waD2At: before } } : { $unset: { waD2At: 1 } }), $push: { trail: S.trailOp("whatsapp", `Day 3 live WhatsApp could not be sent: ${r.error}`, "AiSensy") } });
  await record({ ...base, status: "failed", params, error: r.error });
  return { status: "failed", reason: r.error };
}
export async function catchUpDay2({ by = "Admin", now = new Date() } = {}) {
  const d = d2Cfg({ aisensy: aiCfg(await S.getCfg()) }), t = istNow(now);
  if (!d.enabled) throw fail("Switch the Day 3 live message on and press Save settings first");
  const pre = !!d.preCampaignName && t.hhmm < d.from;
  if (!pre && (!d.campaignName || !d.sessionText)) throw fail("Fill the campaign name and the “Join Session” line, then press Save settings first");
  if (!d.day3Date) throw fail("Set the Day 3 date and press Save settings first");
  if (t.date !== d.day3Date) throw fail(`Today is not the Day 3 date (${d.day3Date}). The message is for Day 3, so it can only be sent on that day`);
  if (t.hhmm < d.from && !pre) throw fail(`Day 3 is not live yet — the message goes out from ${d.from}`);
  if (t.hhmm >= d.cutoff) throw fail(`It is already past ${d.cutoff}, so the Day 3 session is over and nothing is sent`);
  const leads = await Lead.find({ d2Fus: connectedSince(d.day3Date), $or: day2Unsent(d) }).select("_id d2Assigned assignedTo").limit(3000).lean();
  for (const l of leads) day2Soon(l._id, { callerName: l.d2Assigned || l.assignedTo || "", by });
  return { queued: leads.length };
}
export const triggerDay2 = (leadId, opts = {}) => enqueue(() => sendDay2(leadId, opts));
export const day2Soon = (leadId, opts) => triggerDay2(leadId, opts).catch((e) => console.error("[whatsapp] day2 failed:", e.message));

export async function sendTestDay2({ phone, name = "Test", callerName = "Team", by = "Admin", pre = false }) {
  const d = d2Cfg({ aisensy: aiCfg(await S.getCfg()) });
  if (pre && !d.preCampaignName) throw fail("Enter the AiSensy campaign name for the Day 3 reminder and press Save settings first");
  const params = pre ? d2PreParams({ name }) : d2Params({ name, d: { sessionText: d.sessionText || "https://example.com/zoom" } });
  const base = { kind: "day2-test", name, phone: String(phone || ""), campaign: pre ? d.preCampaignName : d.campaignName, by };
  if (String(phone || "").replace(/\D/g, "").length < 10) throw fail("Enter the phone number to send the test to");
  const r = pre
    ? await deliverReminder({ campaignName: d.preCampaignName, phone, name, params })
    : await deliver({ a: { campaignName: d.campaignName, media: d2Media(d) }, phone, name, params });
  await record({ ...base, status: r.ok ? "sent" : "failed", params, response: r.response, error: r.error });
  return r.ok ? { status: "sent" } : { status: "failed", reason: r.error };
}

// ---- Tarot Mastery Retreat: lead call connected -> invitation WhatsApp (approved template ut_tmr_inv_ft_01) ---------------
//   • Fires when one of the lead's OWN calls (Lead follow-ups FU1, FU2…) is saved as Connected AND the lead's Workshop Name is
//     "Tarot Mastery Retreat" or "TMR" (the names are editable in Settings). Once per lead (waTmrAt, separate from every other flag).
//   • Such a lead does NOT also get the generic welcome (see tmrHandles) — one Connected call, one message.
//   • 5 variables, in order: {{1}} first name · {{2}} workshop name · {{3}} date · {{4}} time · {{5}} community link.
//   • "Send until" (India date, default the last retreat day): after it the invitation would be wrong, so nothing is sent and the reason is logged.
const TMR_DEF = {
  enabled: true, campaignName: "ut_tmr_inv_ft_01", workshopNames: "Tarot Mastery Retreat, TMR", workshopName: "Tarot Mastery Retreat",
  dateText: "12th & 13th December (Saturday & Sunday)", timeText: "10 AM to 6 PM", communityLink: "https://chat.whatsapp.com/GjMMd3sUZvtArwCUuXMOFi", sendUntil: "2026-12-13", mediaUrl: "",
};
export const tmrCfg = (cfg) => { const t = { ...TMR_DEF, ...(cfg?.aisensy?.tmr || {}) }; if (!String(t.workshopNames || "").trim()) t.workshopNames = TMR_DEF.workshopNames; return t; };
export function cleanTmr(t = {}) {
  const m = { ...TMR_DEF, ...t };
  const out = {
    enabled: m.enabled !== false && m.enabled !== "false", campaignName: clip(m.campaignName, 80), workshopNames: clip(m.workshopNames, 200) || TMR_DEF.workshopNames, workshopName: clip(m.workshopName, 80),
    dateText: clip(m.dateText, 120), timeText: clip(m.timeText, 60), communityLink: clip(m.communityLink, 300), sendUntil: clip(m.sendUntil, 10), mediaUrl: clip(m.mediaUrl, 500),
  };
  if (out.sendUntil && !/^\d{4}-\d{2}-\d{2}$/.test(out.sendUntil)) throw fail("The “send until” date must be a valid date");
  if (out.communityLink && !URL_OK.test(out.communityLink)) throw fail("The Tarot Mastery Retreat community link must start with https://");
  if (out.mediaUrl && !URL_OK.test(out.mediaUrl)) throw fail("The Tarot Mastery Retreat header image / video / document link must start with https://");
  if (out.enabled && !out.campaignName) throw fail("Enter the AiSensy campaign name for the Tarot Mastery Retreat message before turning it on");
  return out;
}
export function tmrProblems(cfg) {
  const t = tmrCfg(cfg), out = [];
  if (!keyIsSet()) out.push("AISENSY_API_KEY is not set on the server (Render → Environment), then redeploy");
  if (!t.enabled) out.push("Tarot Mastery Retreat message is switched off");
  if (!t.campaignName) out.push("Tarot Mastery Retreat AiSensy campaign name is empty");
  if (!t.workshopName) out.push("Workshop name ({{2}}) is empty");
  if (!t.dateText) out.push("Date ({{3}}) is empty");
  if (!t.timeText) out.push("Time ({{4}}) is empty");
  if (!t.communityLink) out.push("Community link ({{5}}) is empty");
  if (t.sendUntil && t.sendUntil < istNow().date) out.push(`The “send until” date (${t.sendUntil}) has passed — nothing is sent until it is moved`);
  return out;
}
// true when this lead's invitation is the retreat message (so the generic welcome must stay quiet for them)
export const tmrHandles = (lead, a) => { const t = tmrCfg({ aisensy: a }); return isTmrWorkshop(lead?.workshop, t.workshopNames); }; // always: retreat leads get no generic welcome either
// A template with an image, video or document header needs that file's link in the request ("Media URL Missing" otherwise).
const tmrMedia = (t) => (t.mediaUrl ? { url: t.mediaUrl, filename: "retreat" } : undefined);
const tmrVars = (t, name) => tmrParams({ name, workshop: t.workshopName, date: t.dateText, time: t.timeText, link: t.communityLink });

export async function sendTmr(leadId, { by = "System", force = false, now = new Date() } = {}) {
  const a = aiCfg(await S.getCfg()), t = tmrCfg({ aisensy: a });
  if (!force) return { status: "skipped", reason: "Tarot Mastery Retreat leads are call-only - no WhatsApp message is sent automatically" };
  const lead = await Lead.findById(leadId);
  if (!lead) throw fail("Lead not found", 404);
  const base = { kind: "tmr", leadId: String(lead._id), leadKey: lead.key, name: lead.name, phone: lead.phone, campaign: t.campaignName, by };
  const skip = async (reason) => {
    await record({ ...base, status: "skipped", error: reason });
    await Lead.updateOne({ _id: lead._id }, { $push: { trail: S.trailOp("whatsapp", `Tarot Mastery Retreat WhatsApp not sent — ${String(reason).replace(/^Skipped — /, "")}`, "AiSensy") } }).catch(() => {});
    return { status: "skipped", reason };
  };

  if (!force && lead.waTmrAt) return { status: "skipped", reason: "Tarot Mastery Retreat message already sent to this lead" };
  if (!force && !isTmrWorkshop(lead.workshop, t.workshopNames)) return skip(`Skipped — this lead's workshop is “${lead.workshop || "not set"}”, not the Tarot Mastery Retreat`);
  if (!force && t.sendUntil && istNow(now).date > t.sendUntil) return skip(`Skipped — the retreat invitation is only sent until ${t.sendUntil}`);
  const params = tmrVars(t, lead.name);
  if (params.some((p) => !p)) return skip("Skipped — the workshop name, date, time and community link must all be filled in Settings → WhatsApp → Tarot Mastery Retreat");
  if (destinationFor(lead.phone).length < 11) return skip("Skipped — this lead has no valid phone number");

  // claim: only one request may send for this lead
  const before = lead.waTmrAt || null;
  const claimed = await Lead.findOneAndUpdate(force ? { _id: lead._id } : { _id: lead._id, waTmrAt: null }, { $set: { waTmrAt: new Date() } });
  if (!claimed) return { status: "skipped", reason: "Tarot Mastery Retreat message already sent to this lead" };

  const r = await deliver({ a: { campaignName: t.campaignName, media: tmrMedia(t) }, phone: lead.phone, name: lead.name, params });
  if (r.ok) {
    await record({ ...base, status: "sent", params, response: r.response });
    await Lead.updateOne({ _id: lead._id }, { $set: { msgSent: sentStamp(), sheetDirty: true }, $push: { trail: S.trailOp("whatsapp", `Tarot Mastery Retreat WhatsApp sent via AiSensy (by ${by})`, "AiSensy") } });
    return { status: "sent" };
  }
  // release the claim so the next Connected save, the Settings catch-up button or an admin's Resend can try again
  await Lead.updateOne({ _id: lead._id }, { ...(before ? { $set: { waTmrAt: before } } : { $unset: { waTmrAt: 1 } }), $push: { trail: S.trailOp("whatsapp", `Tarot Mastery Retreat WhatsApp could not be sent: ${r.error}`, "AiSensy") } });
  await record({ ...base, status: "failed", params, error: r.error });
  return { status: "failed", reason: r.error };
}
// Catch-up: calls saved as Connected BEFORE the automation was ready get the invitation too (once each; the "send until" rule still applies).
export async function catchUpTmr({ by = "Admin", now = new Date() } = {}) {
  const t = tmrCfg({ aisensy: aiCfg(await S.getCfg()) });
  if (!t.enabled) throw fail("Switch the Tarot Mastery Retreat message on and press Save settings first");
  if (!t.campaignName || !t.workshopName || !t.dateText || !t.timeText || !t.communityLink) throw fail("Fill the campaign name, workshop name, date, time and community link, then press Save settings first");
  if (t.sendUntil && istNow(now).date > t.sendUntil) throw fail(`The retreat invitation is only sent until ${t.sendUntil}, so nothing is queued`);
  const all = await Lead.find({ fus: { $elemMatch: { status: "Connected" } }, waTmrAt: null, workshop: { $nin: [null, ""] } }).select("_id workshop").limit(3000).lean();
  const leads = all.filter((l) => isTmrWorkshop(l.workshop, t.workshopNames));
  for (const l of leads) tmrSoon(l._id, { by });
  return { queued: leads.length };
}
export const triggerTmr = (leadId, opts = {}) => enqueue(() => sendTmr(leadId, opts));
// fire-and-forget: never slows the caller down and never throws
export const tmrSoon = (leadId, opts) => triggerTmr(leadId, opts).catch((e) => console.error("[whatsapp] tmr failed:", e.message));

// Settings -> "Send a Tarot Mastery Retreat test": same campaign and variables, to any number, no lead involved
export async function sendTestTmr({ phone, name = "Test", by = "Admin" }) {
  const t = tmrCfg({ aisensy: aiCfg(await S.getCfg()) });
  const params = tmrVars(t, name);
  const base = { kind: "tmr-test", name, phone: String(phone || ""), campaign: t.campaignName, by };
  if (String(phone || "").replace(/\D/g, "").length < 10) throw fail("Enter the phone number to send the test to");
  if (params.some((p) => !p)) throw fail("Fill the workshop name, date, time and community link and press Save settings first");
  const r = await deliver({ a: { campaignName: t.campaignName, media: tmrMedia(t) }, phone, name, params });
  await record({ ...base, status: r.ok ? "sent" : "failed", params, response: r.response, error: r.error });
  return r.ok ? { status: "sent" } : { status: "failed", reason: r.error };
}
