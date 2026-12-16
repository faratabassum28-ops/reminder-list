import http from "node:http";
import assert from "node:assert/strict";
// Flow test (needs a throw-away MongoDB):  FLOW_TEST_MONGO_URI=mongodb://127.0.0.1:27017/lead_flow_test npm run test:leadfms:flow
// It DROPS that database, so it refuses to run unless the name ends in "_test" or "_e2e".
import { fileURLToPath } from "node:url";
const B = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, ""); // backend/leadfms
const NM = fileURLToPath(new URL("../../node_modules", import.meta.url)).replace(/\/$/, ""); // the hub's node_modules
const URI = process.env.FLOW_TEST_MONGO_URI;
if (!URI || !/(_test|_e2e)(\?|$)/.test(URI)) { console.error("Set FLOW_TEST_MONGO_URI to a throw-away database whose name ends in _test"); process.exit(1); }
const open = (h) => new Promise((r) => { const s = http.createServer(h); s.listen(0, "127.0.0.1", () => r(s)); });

// ---- fake Google sheet (Apps Script web app) ----
const dmy = (d) => { const p = (n) => String(n).padStart(2, "0"); const l = new Date(d.getTime() + 330 * 6e4); return `${p(l.getUTCDate())}/${p(l.getUTCMonth() + 1)}/${l.getUTCFullYear()} ${p(l.getUTCHours())}:${p(l.getUTCMinutes())}:${p(l.getUTCSeconds())}`; };
// the real sheet has "Workshop Start Date" BEFORE "Workshop Name", plus WhatsApp Link / Msg Sent / Call Status (the script maps them to fixed names)
const HEAD = ["Timestamp", "Lead Name", "Lead Email", "Lead Phone", "UTW Date", "Assigned To", "Workshop Name", "Level", "Profession", "City", "WhatsApp Link", "Msg Sent", "Call Status"];
let rows = [HEAD];
const posts = [];
const sheet = await open((req, res) => { res.setHeader("content-type", "application/json");
  if (req.method === "POST") { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => { const j = JSON.parse(b); posts.push(j); res.end(JSON.stringify({ ok: true, updated: (j.updates || []).length, missing: [] })); }); return; }
  res.end(JSON.stringify({ ok: true, rows })); });

// ---- fake AiSensy ----
const sent = []; let mode = "ok";
const ai = await open((req, res) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => {
  const j = JSON.parse(b); sent.push(j);
  if (mode === "500") { res.statusCode = 500; return res.end("boom"); }
  if (mode === "false") { res.statusCode = 200; return res.end('{"success":"false","message":"Campaign not live"}'); }
  res.statusCode = 200; res.end('{"success":"true","submitted_message_id":"x"}');
}); });
process.env.AISENSY_ENDPOINT = `http://127.0.0.1:${ai.address().port}/api`;
process.env.AISENSY_API_KEY = "KEY";
process.env.MONGO_URI = URI; process.env.LEADFMS_MONGO_URI = URI; // this app's models use their own connection to the same throw-away database

const mongoose = (await import(NM + "/mongoose/index.js")).default;
await mongoose.connect(process.env.MONGO_URI); await mongoose.connection.dropDatabase();
const S = await import(B + "/utils/leadService.js"), W = await import(B + "/utils/waService.js"), SS = await import(B + "/utils/sheetSync.js");
const { Lead, WaMessage } = await import(B + "/models/Lead.js");
const express = (await import(NM + "/express/index.js")).default;
const intake = (await import(B + "/routes/intake.js")).default;

let n = 0; const t = async (name, fn) => { try { await fn(); n++; console.log("  ✓", name); } catch (e) { console.log("  ✗", name, "\n    ", e.message); process.exitCode = 1; } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const cfg0 = await S.getCfg();
await S.setCfg({ ...cfg0, sheetUrl: `http://127.0.0.1:${sheet.address().port}/exec`, sheetToken: "TOK123",
  aisensy: { enabled: true, trigger: "status", campaignName: "welcome_live", triggerStatus: "Connected", startText: "Sat 15 Nov 7 PM", communityLink: "https://zoom.us/j/1", onlyPaid: false } });

const now = new Date(), old = new Date(Date.now() - 30 * 864e5);
rows.push([dmy(new Date(now - 5 * 6e4)), "priya sharma", "priya@x.com", "9876543210", "", "Dolly", "Delhi Workshop", "", "", ""]);
rows.push([dmy(old), "old lead", "old@x.com", "9123456780", "", "Dolly", "Delhi Workshop", "", "", ""]);
rows.push(["", "no stamp", "", "9000000001", "", "", "", "", "", ""]);   // blank Timestamp and blank Assigned To

console.log("Sheet -> FMS (FU1)");
let r;
await t("import creates 3 leads", async () => { r = await SS.runSync(); assert.equal(r.added, 3); assert.equal(await Lead.countDocuments(), 3); });
await t("new lead: FU1 is due NOW (not 16:00 / not Monday)", async () => { const l = await Lead.findOne({ phone10: "9876543210" }); const d = Math.abs(l.fus[0].planned - Date.now()); assert.ok(d < 30_000, "FU1 planned " + l.fus[0].planned); assert.ok(l.fus[1].planned > l.fus[0].planned); assert.equal(l.fus.length, 3); assert.equal(l.assignedTo, "Dolly"); });
await t("row with blank timestamp also lands in FU1", async () => { const l = await Lead.findOne({ phone10: "9000000001" }); assert.ok(Math.abs(l.fus[0].planned - Date.now()) < 30_000); });
await t("30-day-old history row keeps its old plan (does not flood FU1)", async () => { const l = await Lead.findOne({ phone10: "9123456780" }); assert.ok(l.fus[0].planned < old.getTime() + 2 * 864e5); });
await t("re-import never duplicates", async () => { r = await SS.runSync(); assert.equal(r.added, 0); assert.equal(await Lead.countDocuments(), 3); });
await t("one bad row does not stop the others", async () => {
  await Lead.updateOne({ phone10: "9876543210" }, { $set: { key: "ZZ" } }); // simulate a key clash on a later row
  rows.push([dmy(new Date()), "A", "", "9111111111", "", "Dolly", "", "", "", ""]); rows.push([dmy(new Date()), "B", "", "9222222222", "", "Dolly", "", "", "", ""]);
  r = await SS.runSync(); assert.equal(r.added, 2); await Lead.updateOne({ phone10: "9876543210" }, { $set: { key: "9876543210" } });
});

console.log("Instant ping from the sheet");
const app = express(); app.use(express.json()); app.use("/api/intake", intake);
const api = await open(app); const U = `http://127.0.0.1:${api.address().port}/api/intake/sheet`;
await t("wrong token refused", async () => assert.equal((await fetch(U + "?token=nope", { method: "POST" })).status, 401));
await t("no token refused", async () => assert.equal((await fetch(U, { method: "POST" })).status, 401));
await t("right token starts an import; the new row appears in seconds", async () => {
  rows.push([dmy(new Date()), "Instant", "", "9333333333", "", "Dolly", "", "", "", ""]);
  const res = await fetch(U + "?token=TOK123", { method: "POST" }); assert.equal(res.status, 200);
  for (let i = 0; i < 40 && !(await Lead.findOne({ phone10: "9333333333" })); i++) await wait(250);
  const l = await Lead.findOne({ phone10: "9333333333" }); assert.ok(l); assert.ok(Math.abs(l.fus[0].planned - Date.now()) < 30_000);
});
await t("50 pings at once -> still no duplicates, no crash", async () => {
  for (let i = 0; i < 5; i++) rows.push([dmy(new Date()), "Bulk" + i, "", "98000000" + String(10 + i), "", "Dolly", "", "", "", ""]);
  await Promise.all(Array.from({ length: 50 }, () => fetch(U + "?token=TOK123", { method: "POST" })));
  await wait(2500); assert.equal(await Lead.countDocuments({ name: /^Bulk/ }), 5);
});

console.log("AiSensy (trigger = a call saved as Connected)");
const lead = await Lead.findOne({ phone10: "9876543210" });
await t("arrival did NOT message anyone in 'status' mode", async () => { await wait(500); assert.equal(sent.length, 0); });
await t("Connected -> exactly one request with 4 params, +91 number", async () => {
  await W.triggerWelcome(lead._id, { callerName: "Dolly", by: "Dolly" });
  assert.equal(sent.length, 1); const b = sent[0];
  assert.deepEqual(b.templateParams, ["Priya", "Dolly", "Sat 15 Nov 7 PM", "https://zoom.us/j/1"]); assert.equal(b.destination, "+919876543210"); assert.equal(b.campaignName, "welcome_live"); assert.equal(b.apiKey, "KEY");
  assert.ok((await Lead.findById(lead._id)).waWelcomeAt); assert.ok(!(await Lead.findById(lead._id)).waPendingAt);
});
await t("second Connected save never sends twice", async () => { const x = await W.triggerWelcome(lead._id, { callerName: "Dolly" }); assert.equal(x.status, "skipped"); assert.equal(sent.length, 1); });
const l2 = await Lead.findOne({ phone10: "9111111111" });
await t("AiSensy down (500) -> failed, logged, kept pending", async () => {
  mode = "500"; const x = await W.triggerWelcome(l2._id, { callerName: "Dolly" }); assert.equal(x.status, "failed");
  const d = await Lead.findById(l2._id); assert.ok(!d.waWelcomeAt); assert.ok(d.waPendingAt); assert.equal(d.waTries, 1);
  assert.equal(await WaMessage.countDocuments({ status: "failed" }), 1);
});
await t("background retry waits (backoff), then delivers once AiSensy is back", async () => {
  mode = "ok"; const before = sent.length; let rr = await W.retryPending(); assert.equal(rr.retried, 0); assert.equal(sent.length, before);
  await Lead.updateOne({ _id: l2._id }, { $set: { waTriedAt: new Date(Date.now() - 3 * 60_000) } });
  rr = await W.retryPending(); assert.equal(rr.retried, 1); assert.equal(sent.length, before + 1);
  const d = await Lead.findById(l2._id); assert.ok(d.waWelcomeAt); assert.ok(!d.waPendingAt);
  rr = await W.retryPending(); assert.equal(rr.retried, 0);
});
const l3 = await Lead.findOne({ phone10: "9222222222" });
await t("HTTP 200 with {success:false} counts as FAILED (not silently 'sent')", async () => {
  mode = "false"; const x = await W.triggerWelcome(l3._id, { callerName: "Dolly" }); assert.equal(x.status, "failed"); assert.match(x.reason, /not live/); assert.ok(!(await Lead.findById(l3._id)).waWelcomeAt); mode = "ok";
});
await t("gives up after 5 failures (no endless retries)", async () => {
  mode = "500"; await Lead.updateOne({ _id: l3._id }, { $set: { waTries: 4, waTriedAt: new Date(Date.now() - 3600_000) } });
  await W.retryPending(); assert.equal((await Lead.findById(l3._id)).waTries, 5); const c = sent.length;
  await Lead.updateOne({ _id: l3._id }, { $set: { waTriedAt: new Date(Date.now() - 3600_000) } }); const rr = await W.retryPending(); assert.equal(rr.retried, 0); assert.equal(sent.length, c); mode = "ok";
});
await t("incomplete settings -> skipped + logged once, sent later when fixed", async () => {
  const c = await S.getCfg(); await S.setCfg({ ...c, aisensy: { ...c.aisensy, communityLink: "" } });
  const l4 = await Lead.findOne({ phone10: "9333333333" }); const b4 = sent.length;
  const x = await W.triggerWelcome(l4._id, { callerName: "Dolly" }); assert.equal(x.status, "skipped"); assert.equal(sent.length, b4);
  const logs = await WaMessage.countDocuments({ status: "skipped" }); await W.retryPending(); await W.retryPending(); assert.equal(await WaMessage.countDocuments({ status: "skipped" }), logs, "retries must not spam the log");
  await S.setCfg({ ...(await S.getCfg()), aisensy: { ...c.aisensy } }); const rr = await W.retryPending(); assert.equal(rr.retried >= 1, true); assert.ok((await Lead.findById(l4._id)).waWelcomeAt);
});
await t("readiness checklist", async () => { const c = await S.getCfg(); assert.deepEqual(W.problems(c), []); assert.ok(W.problems({ ...c, aisensy: { ...c.aisensy, campaignName: "" } }).length >= 1); });

console.log("Tarot Mastery Retreat (workshop = Tarot Mastery Retreat / TMR, call Connected)");
{
  const tmrLead = async (phone, name, workshop) => Lead.create({ key: phone, phone, name, ts: new Date(), workshop, assignedTo: "Dolly", fus: S.planNew(new Date(), await S.getCfg()) });
  const c0 = await S.getCfg(); await S.setCfg({ ...c0, aisensy: { ...c0.aisensy, tmr: { enabled: true, campaignName: "ut_tmr_inv_ft_01", sendUntil: "" } } }); // no date limit for the main checks
  const T = await tmrLead("9700000001", "meera nair", "Tarot Mastery Retreat"), T2 = await tmrLead("9700000002", "tina", "tmr"), O = await tmrLead("9700000003", "other person", "Delhi Workshop");
  await t("TMR lead Connected -> one request: template campaign, 5 params, +91 number", async () => {
    const b = sent.length; const x = await W.triggerTmr(T._id, { by: "Dolly" }); assert.equal(x.status, "sent"); assert.equal(sent.length, b + 1);
    const r = sent[sent.length - 1]; assert.equal(r.campaignName, "ut_tmr_inv_ft_01"); assert.equal(r.destination, "+919700000001");
    assert.deepEqual(r.templateParams, ["Meera", "Tarot Mastery Retreat", "12th & 13th December (Saturday & Sunday)", "10 AM to 6 PM", "https://chat.whatsapp.com/GjMMd3sUZvtArwCUuXMOFi"]);
    assert.ok((await Lead.findById(T._id)).waTmrAt);
  });
  await t("a second Connected save never sends twice", async () => { const b = sent.length; const x = await W.triggerTmr(T._id, {}); assert.equal(x.status, "skipped"); assert.equal(sent.length, b); });
  await t("workshop written as TMR also works", async () => { const b = sent.length; assert.equal((await W.triggerTmr(T2._id, {})).status, "sent"); assert.equal(sent.length, b + 1); });
  await t("a lead of another workshop gets nothing from the retreat automation", async () => { const b = sent.length; const x = await W.triggerTmr(O._id, {}); assert.equal(x.status, "skipped"); assert.equal(sent.length, b); assert.ok(!(await Lead.findById(O._id)).waTmrAt); });
  await t("TMR lead does NOT also get the generic welcome (no double message)", async () => {
    const T3 = await tmrLead("9700000004", "no double", "TMR"); const b = sent.length;
    const x = await W.triggerWelcome(T3._id, { callerName: "Dolly" }); assert.equal(x.status, "skipped"); assert.equal(sent.length, b); assert.ok(!(await Lead.findById(T3._id)).waPendingAt);
  });
  await t("AiSensy down -> failed, claim released, next try delivers", async () => {
    const T4 = await tmrLead("9700000005", "retry me", "TMR"); mode = "500"; const x = await W.triggerTmr(T4._id, {}); assert.equal(x.status, "failed");
    assert.ok(!(await Lead.findById(T4._id)).waTmrAt); mode = "ok"; assert.equal((await W.triggerTmr(T4._id, {})).status, "sent");
  });
  await t("catch-up queues only TMR leads already Connected and not yet messaged", async () => {
    const C = await tmrLead("9700000006", "late connect", "Tarot Mastery Retreat"); await Lead.updateOne({ _id: C._id }, { $set: { "fus.0.status": "Connected", "fus.0.actual": new Date() } });
    const b = sent.length; const r = await W.catchUpTmr({}); assert.equal(r.queued, 1); await wait(1500); assert.equal(sent.length, b + 1); assert.equal(sent[sent.length - 1].destination, "+919700000006");
    assert.equal((await W.catchUpTmr({})).queued, 0);
  });
  await t("after the 'send until' date nothing is sent and the reason is logged", async () => {
    const c = await S.getCfg(); await S.setCfg({ ...c, aisensy: { ...c.aisensy, tmr: { ...c.aisensy.tmr, sendUntil: "2026-12-13" } } });
    const L = await tmrLead("9700000007", "too late", "TMR"); const b = sent.length; const x = await W.sendTmr(L._id, { now: new Date("2026-12-14T05:00:00Z") });
    assert.equal(x.status, "skipped"); assert.match(x.reason, /2026-12-13/); assert.equal(sent.length, b);
    assert.equal((await W.sendTmr(L._id, { now: new Date("2026-12-13T12:00:00Z") })).status, "sent"); // still fine on the last day
    await S.setCfg({ ...(await S.getCfg()), aisensy: { ...c.aisensy, tmr: { ...c.aisensy.tmr, sendUntil: "" } } });
  });
  await t("switched off -> nothing sent, and the generic welcome works for TMR leads again", async () => {
    const c = await S.getCfg(); await S.setCfg({ ...c, aisensy: { ...c.aisensy, tmr: { ...c.aisensy.tmr, enabled: false } } });
    const L = await tmrLead("9700000008", "switched off", "TMR"); const b = sent.length; assert.equal((await W.sendTmr(L._id, {})).status, "skipped"); assert.equal(sent.length, b);
    assert.equal((await W.triggerWelcome(L._id, { callerName: "Dolly" })).status, "sent");
    await S.setCfg({ ...(await S.getCfg()), aisensy: { ...c.aisensy, tmr: { ...c.aisensy.tmr, enabled: true } } });
  });
}

console.log("AiSensy (trigger = a new lead arrives)");
await S.setCfg({ ...(await S.getCfg()), aisensy: { ...(await S.getCfg()).aisensy, trigger: "arrival" } });
await t("new sheet lead is messaged automatically within the run; old history row is NOT", async () => {
  const b = sent.length;
  rows.push([dmy(new Date()), "arrive me", "", "9444444444", "", "Meera", "", "", "", ""]);
  rows.push([dmy(new Date(Date.now() - 20 * 864e5)), "history", "", "9555555555", "", "Meera", "", "", "", ""]);
  await SS.runSync(); await wait(1500);
  const got = sent.slice(b); assert.equal(got.length, 1); assert.equal(got[0].destination, "+919444444444"); assert.equal(got[0].templateParams[1], "Meera");
});
await t("Connected save does not double-send in arrival mode", async () => { const b = sent.length; const l5 = await Lead.findOne({ phone10: "9444444444" }); const x = await W.triggerWelcome(l5._id, { callerName: "Meera" }); assert.equal(x.status, "skipped"); assert.equal(sent.length, b); });

console.log("Same person registers again -> a new registration (own lead, own follow-ups)");
await S.setCfg({ ...(await S.getCfg()), bookingUrl: "", aisensy: { ...(await S.getCfg()).aisensy, enabled: false } });
await t("a NEW row for a phone that is already a lead = a second registration: new lead in FU1, the first one untouched", async () => {
  const ex = await Lead.findOne({ phone10: "9000000001" }); ex.fus.forEach((f) => { f.actual = new Date(); f.status = "Connected"; }); ex.markModified("fus"); ex.waWelcomeAt = new Date(); await ex.save();
  rows.push([dmy(new Date()), "Ravi", "", "9000000001", "", "Dolly", "second workshop", "", "", "", "", "", ""]);
  const r = await SS.runSync(); assert.equal(r.again, 1); assert.equal(r.added, 1);
  const all = await Lead.find({ phone10: "9000000001" }).sort({ ts: 1 }); assert.equal(all.length, 2);
  assert.ok(all[0].fus[0].actual, "first registration must keep its calls"); assert.notEqual(all[0].key, all[1].key); assert.match(all[1].key, /^9000000001#/);
  assert.equal(all[1].workshop, "second workshop"); assert.ok(!all[1].fus[0].actual); assert.ok(Math.abs(all[1].fus[0].planned - Date.now()) < 30_000, "FU1 not due now"); assert.equal(all[1].fus.length, 3);
  assert.ok(all[1].trail.some((x) => /Registered again/.test(x.text)));
});
await t("re-reading the same rows every minute creates nothing more", async () => {
  const r = await SS.runSync(); assert.equal(r.added, 0); assert.equal(r.again, 0); assert.equal(await Lead.countDocuments({ phone10: "9000000001" }), 2);
});
await t("a double click on the form (same workshop, minutes apart) is NOT a new registration", async () => {
  rows.push([dmy(new Date(Date.now() + 2 * 6e4)), "Ravi", "", "9000000001", "", "Dolly", "second workshop", "", "", "", "", "", ""]);
  const r = await SS.runSync(); assert.equal(r.added, 0); assert.equal(await Lead.countDocuments({ phone10: "9000000001" }), 2);
});
await t("an old row for a person with several registrations is history — nothing is created or changed", async () => {
  rows.push([dmy(new Date(Date.now() - 3 * 864e5)), "Old Again", "", "9000000001", "", "Dolly", "", "", "", "", "", "", ""]);
  const r = await SS.runSync(); assert.equal(r.added, 0); assert.equal(r.again, 0); assert.equal(await Lead.countDocuments({ phone10: "9000000001" }), 2);
});
await t("workshop days: Settings -> Workshops decides days and follow-ups per day; ratio dealing is exact", async () => {
  const cfg = { ...(await S.getCfg()), workshops: S.cleanWorkshops([{ name: "One Day", days: 1, fu: 0 }, { name: "Three Day", days: 3, fu: 2 }]) };
  assert.deepEqual([S.wsInfo(cfg, "one day").days, S.wsInfo(cfg, "one day").fu], [1, 1]);
  assert.equal(S.wsInfo(cfg, "Three Day").days, 3); assert.equal(S.attFus(cfg, "One Day").length, 1); assert.equal(S.attFus(cfg, "Three Day").length, 2);
  const out = S.dealByRatio(100, [{ name: "A", share: 2 }, { name: "B", share: 1 }, { name: "C", share: 1 }]);
  assert.deepEqual([out.filter((x) => x === "A").length, out.filter((x) => x === "B").length, out.filter((x) => x === "C").length], [50, 25, 25]);
});

console.log("Real-sheet columns: WhatsApp Link, Msg Sent, write-back");
const row = (name, phone, extra = {}) => { const r = [dmy(new Date()), name, "", phone, "", "Meera", "", "", "", "", "", "", ""]; Object.entries(extra).forEach(([k, v]) => (r[HEAD.indexOf(k)] = v)); return r; };
await S.setCfg({ ...(await S.getCfg()), aisensy: { ...(await S.getCfg()).aisensy, enabled: true, trigger: "arrival", communityLink: "https://default.example/group" } });
await t("a lead's own WhatsApp Link is used as {{4}} (default only as a fallback)", async () => {
  const b = sent.length;
  rows.push(row("Own Link", "9666666661", { "WhatsApp Link": "https://chat.whatsapp.com/OWN1" })); rows.push(row("No Link", "9666666662"));
  await SS.runSync(); await wait(2000);
  const got = sent.slice(b).sort((x, y) => x.destination.localeCompare(y.destination)); assert.equal(got.length, 2);
  assert.equal(got[0].templateParams[3], "https://chat.whatsapp.com/OWN1"); assert.equal(got[1].templateParams[3], "https://default.example/group");
});
await t("Msg Sent already filled (Pabbly sent it) -> the website does NOT send again", async () => {
  const b = sent.length; rows.push(row("Pabbly Done", "9666666663", { "Msg Sent": "Sent 09/11/2026 13:25", "WhatsApp Link": "https://chat.whatsapp.com/X" }));
  await SS.runSync(); await wait(1500); assert.equal(sent.length, b);
  const l = await Lead.findOne({ phone10: "9666666663" }); assert.ok(l.waWelcomeAt); assert.equal(l.waLink, "https://chat.whatsapp.com/X");
});
await t("after sending, Msg Sent + Call Status are written back to the sheet", async () => {
  posts.length = 0; const l = await Lead.findOne({ phone10: "9666666661" }); assert.match(l.msgSent, /^Sent \d\d\/\d\d\/\d{4} \d\d:\d\d$/); assert.equal(l.sheetDirty, true);
  await S.pushDirty(); const u = posts.flatMap((p) => p.updates).find((x) => x.phone === "9666666661"); assert.ok(u, "no write-back sent"); assert.match(u.msgSent, /^Sent /);
});
await t("Workshop Start Date does not become the workshop name; WhatsApp Link is not the name", async () => { const l = await Lead.findOne({ phone10: "9666666661" }); assert.equal(l.workshop || "", ""); assert.equal(l.name, "Own Link"); });

console.log("Day 1 connected -> Day 2 invitation + replay");
{
  const dl = await Lead.create({ key: "d1-test-1", name: "meera nair", phone: "9555555551", ts: new Date(), source: "manual", assignedTo: "Dolly" });
  const base = await S.getCfg();
  const D = (o) => S.setCfg({ ...base, aisensy: { ...base.aisensy, d1: { enabled: true, campaignName: "day2_invite_live", day2Date: "2026-11-25", cutoff: "16:00", recordingLink: "https://lp.example/replay", joinLink: "https://link.example/zoom", ...o } } });
  const at = (hhmm, date = "2026-11-25") => new Date(`${date}T${hhmm}:00+05:30`);
  await t("off by default -> nothing sent", async () => { const b = sent.length; await S.setCfg({ ...base, aisensy: { ...base.aisensy, d1: { enabled: false } } }); const x = await W.sendDay1(dl._id, { callerName: "Dolly", now: at("11:00") }); assert.equal(x.status, "skipped"); assert.equal(sent.length, b); });
  await t("wrong day -> skipped and logged, flag NOT set", async () => { await D({}); const b = sent.length; const x = await W.sendDay1(dl._id, { callerName: "Dolly", now: at("11:00", "2026-11-24") }); assert.equal(x.status, "skipped"); assert.match(x.reason, /not the Day 2 date/); assert.equal(sent.length, b); assert.ok(!(await Lead.findById(dl._id)).waD1At); });
  await t("after the cutoff -> skipped", async () => { const b = sent.length; const x = await W.sendDay1(dl._id, { callerName: "Dolly", now: at("16:05") }); assert.equal(x.status, "skipped"); assert.match(x.reason, /after 16:00/); assert.equal(sent.length, b); });
  await t("Day 2 before cutoff -> one request, 4 params in order, own campaign", async () => {
    const b = sent.length; const x = await W.sendDay1(dl._id, { callerName: "Dolly", now: at("11:00") });
    assert.equal(x.status, "sent"); assert.equal(sent.length, b + 1); const r = sent[sent.length - 1];
    assert.deepEqual(r.templateParams, ["Meera", "Dolly", "https://lp.example/replay", "https://link.example/zoom"]); assert.equal(r.campaignName, "day2_invite_live"); assert.equal(r.destination, "+919555555551");
    assert.ok((await Lead.findById(dl._id)).waD1At);
  });
  await t("second Connected never sends twice", async () => { const b = sent.length; const x = await W.sendDay1(dl._id, { callerName: "Dolly", now: at("11:30") }); assert.equal(x.status, "skipped"); assert.equal(sent.length, b); });
  await t("does not use or block the welcome flag", async () => { assert.ok(!(await Lead.findById(dl._id)).waWelcomeAt); });
  await t("AiSensy failure -> logged, claim released so Resend works", async () => {
    const l = await Lead.create({ key: "d1-test-2", name: "ravi", phone: "9555555552", ts: new Date(), source: "manual" });
    mode = "500"; const x = await W.sendDay1(l._id, { callerName: "Dolly", now: at("10:00") }); mode = "ok";
    assert.equal(x.status, "failed"); assert.ok(!(await Lead.findById(l._id)).waD1At);
    const y = await W.sendDay1(l._id, { callerName: "Dolly", force: true }); assert.equal(y.status, "sent");
  });
  await t("missing link -> skipped, nothing sent", async () => { await D({ joinLink: "" }); const l = await Lead.create({ key: "d1-test-3", name: "asha", phone: "9555555553", ts: new Date(), source: "manual" }); const b = sent.length; const x = await W.sendDay1(l._id, { now: at("10:00") }); assert.equal(x.status, "skipped"); assert.equal(sent.length, b); });
  await t("cleanD1 rejects bad link and enabled-without-campaign", async () => { assert.throws(() => W.cleanD1({ enabled: true }), /campaign name/); assert.throws(() => W.cleanD1({ joinLink: "nope" }), /https/); });
  await S.setCfg(base);
}

console.log("Day 2 connected -> Day 3 is live");
{
  const base = await S.getCfg();
  const D = (o) => S.setCfg({ ...base, aisensy: { ...base.aisensy, d2: { enabled: true, campaignName: "day3_live", day3Date: "2026-11-27", from: "16:00", cutoff: "18:00", sessionText: "https://link.example/zoom", mediaUrl: "https://img.example/d3.jpg", ...o } } });
  const at = (hhmm, date = "2026-11-27") => new Date(`${date}T${hhmm}:00+05:30`);
  const mk = (k, ph) => Lead.create({ key: k, name: "kavya rao", phone: ph, ts: new Date(), source: "manual" });
  const l = await mk("d2-test-1", "9555555561");
  await t("off by default -> nothing sent", async () => { const b = sent.length; await S.setCfg({ ...base, aisensy: { ...base.aisensy, d2: { enabled: false } } }); const x = await W.sendDay2(l._id, { now: at("17:00") }); assert.equal(x.status, "skipped"); assert.equal(sent.length, b); });
  await t("before the window with a reminder campaign -> ONE param (name only), reminder campaign, no header image", async () => {
    await D({ preCampaignName: "day3_today_4pm" }); const m = await mk("d2-pre-1", "9555555570"); const b = sent.length;
    const x = await W.sendDay2(m._id, { now: at("07:40"), callerName: "Dolly" }); assert.equal(x.status, "sent"); assert.equal(sent.length, b + 1);
    const r = sent[sent.length - 1]; assert.deepEqual(r.templateParams, ["Kavya"]); assert.equal(r.campaignName, "day3_today_4pm"); assert.ok(!r.media);
  });
  await t("not Day 3 -> skipped", async () => { await D({}); const b = sent.length; const x = await W.sendDay2(l._id, { now: at("17:00", "2026-11-26") }); assert.match(x.reason, /not the Day 3 date/); assert.equal(sent.length, b); });
  await t("before the live window -> skipped", async () => { const b = sent.length; const x = await W.sendDay2(l._id, { now: at("11:00") }); assert.match(x.reason, /not live yet/); assert.equal(sent.length, b); });
  await t("after the window -> skipped", async () => { const b = sent.length; const x = await W.sendDay2(l._id, { now: at("18:10") }); assert.match(x.reason, /after 18:00/); assert.equal(sent.length, b); assert.ok(!(await Lead.findById(l._id)).waD2At); });
  await t("inside the window -> 2 params, own campaign, header image", async () => {
    const b = sent.length; const x = await W.sendDay2(l._id, { now: at("16:30") });
    assert.equal(x.status, "sent"); assert.equal(sent.length, b + 1); const r = sent[sent.length - 1];
    assert.deepEqual(r.templateParams, ["Kavya", "https://link.example/zoom"]); assert.equal(r.campaignName, "day3_live"); assert.equal(r.media.url, "https://img.example/d3.jpg"); assert.equal(r.destination, "+919555555561");
  });
  await t("never twice; independent of the welcome and Day 2 invite flags", async () => {
    const b = sent.length; const x = await W.sendDay2(l._id, { now: at("16:40") }); assert.equal(x.status, "skipped"); assert.equal(sent.length, b);
    const d = await Lead.findById(l._id); assert.ok(d.waD2At); assert.ok(!d.waWelcomeAt); assert.ok(!d.waD1At);
  });
  await t("AiSensy failure -> claim released, Resend works", async () => {
    const m = await mk("d2-test-2", "9555555562"); mode = "500"; const x = await W.sendDay2(m._id, { now: at("17:00") }); mode = "ok";
    assert.equal(x.status, "failed"); assert.ok(!(await Lead.findById(m._id)).waD2At); assert.equal((await W.sendDay2(m._id, { force: true })).status, "sent");
  });
  await t("missing Join Session text -> skipped", async () => { await D({ sessionText: "" }); const m = await mk("d2-test-3", "9555555563"); const b = sent.length; const x = await W.sendDay2(m._id, { now: at("17:00") }); assert.equal(x.status, "skipped"); assert.equal(sent.length, b); });
  await t("cleanD2 validation", async () => { assert.throws(() => W.cleanD2({ enabled: true }), /campaign name/); assert.throws(() => W.cleanD2({ from: "18:00", cutoff: "16:00" }), /later than/); assert.throws(() => W.cleanD2({ mediaUrl: "x" }), /https/); });
  await S.setCfg(base);
}

console.log("Daily share must not undo an attendance upload");
{
  const today = new Date(); const plan = () => [{ planned: new Date(), skipped: false }];
  const mk = (k, ph, by, to) => Lead.create({ key: k, name: k, phone: ph, ts: new Date(), source: "manual", day1: true, d1Assigned: to, d1By: by, d1Fus: plan() });
  const a1 = await mk("share-a1", "9444400001", "paste", "Dolly"), a2 = await mk("share-a2", "9444400002", "paste", "Dolly"), a3 = await mk("share-a3", "9444400003", "paste", "Dolly");
  const au = await mk("share-au", "9444400004", "auto", "Dolly");
  const off = await mk("share-off", "9444400005", "paste", "Gone");
  await t("hand-dealt (paste) Day 1 calls stay with their caller", async () => {
    await S.spreadToday(["Dolly", "Meera"]);
    for (const l of [a1, a2, a3]) { const d = await Lead.findById(l._id); assert.equal(d.d1Assigned, "Dolly"); assert.equal(d.d1By, "paste"); }
  });
  await t("an auto-assigned call may still move to balance the day", async () => { const d = await Lead.findById(au._id); assert.ok(["Dolly", "Meera"].includes(d.d1Assigned)); });
  await t("a pasted call whose owner is off today moves to someone who is working", async () => { const d = await Lead.findById(off._id); assert.ok(["Dolly", "Meera"].includes(d.d1Assigned)); });
}

console.log(`\n${n} checks passed`);
process.exit(process.exitCode || 0);
