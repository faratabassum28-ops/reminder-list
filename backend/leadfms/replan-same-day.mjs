// Lead FMS: pull pending follow-ups of one workshop onto the Settings times of TODAY (same-day FU1 / FU2 / FU3),
// and list the leads that already reached FU2 / FU3 for one caller.
//
//   node leadfms/replan-same-day.mjs --workshop "Tarot UTW"                  dry run: shows what would change
//   node leadfms/replan-same-day.mjs --workshop "Tarot UTW" --apply          does it
//   node leadfms/replan-same-day.mjs --workshop "Tarot UTW" --owner "Name"   lists that caller's leads that are in FU2 / FU3 (never changes anything)
//
// Only steps that are still pending AND planned after today are moved; calls already made are never touched.
import "dotenv/config";
import mongoose from "mongoose";

const arg = (k) => { const i = process.argv.indexOf("--" + k); return i < 0 ? null : process.argv[i + 1] ?? true; };
const apply = process.argv.includes("--apply"), ws = String(arg("workshop") || "").trim().toLowerCase(), owner = String(arg("owner") || "").trim().toLowerCase();
if (!ws) { console.error('Add --workshop "Tarot UTW"'); process.exit(1); }

await mongoose.connect(process.env.MONGO_URI);
const S = await import("./utils/leadService.js");
const { Lead } = await import("./models/Lead.js");
const cfg = await S.getCfg(), now = new Date(), eod = S.endOfDay(now);
console.log("Settings lead plan:", JSON.stringify(cfg.plan), "| attendee plan:", JSON.stringify(cfg.attPlan));

const leads = (await Lead.find({}, "name phone workshop assignedTo d1Assigned d2Assigned d3Assigned fus d1Fus d2Fus d3Fus").lean())
  .filter((l) => String(l.workshop || "").toLowerCase().includes(ws));
console.log(`${leads.length} lead(s) in workshops matching "${ws}"`);

const ops = []; let steps = 0;
for (const l of leads) {
  const $set = {};
  for (const set of S.ALLSETS) {
    const plan = (set === "fus" ? cfg.plan : cfg.attPlan) || [], arr = l[set] || [];
    // pending steps pushed beyond today
    const idx = arr.map((_, i) => i).filter((i) => i < plan.length && !arr[i].actual && !arr[i].skipped && arr[i].planned && new Date(arr[i].planned) > eod && !arr[i].callbackAt);
    if (!idx.length) continue;
    const d0 = +plan[idx[0]].days || 0; let prev = null;
    for (const i of idx) {
      let at = S.slotAt(now, cfg, Math.max(0, (+plan[i].days || 0) - d0), plan[i].time);
      while (prev && at <= prev) at = S.adj(new Date(+at + 864e5), cfg);
      prev = at;
      $set[`${set}.${i}.planned`] = at; $set[`${set}.${i}.dueBy`] = null; steps++;
      console.log(`  ${l.name} (${l.phone}) ${set} FU${i + 1}: ${new Date(arr[i].planned).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}  ->  ${at.toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}`);
    }
  }
  if (Object.keys($set).length) ops.push({ updateOne: { filter: { _id: l._id }, update: { $set, $push: { trail: { at: now, type: "calls", text: "Follow-ups moved to the same-day schedule (admin script)", by: "System" } } } } });
}
console.log(`\n${steps} step(s) on ${ops.length} lead(s) ${apply ? "moved" : "would move (dry run: add --apply)"}`);
if (apply && ops.length) await Lead.bulkWrite(ops);

if (owner) {
  console.log(`\nLeads of "${owner}" that already reached FU2 / FU3:`);
  for (const l of leads) for (const set of S.ALLSETS) {
    const who = (set === "fus" ? l.assignedTo : l[`d${set[1]}Assigned`]) || "";
    if (who.toLowerCase() !== owner) continue;
    const arr = l[set] || [], reached = arr.findIndex((f, i) => i >= 1 && !f.actual && !f.skipped);
    if (reached >= 1 || arr.slice(1).some((f) => f.actual))
      console.log(`  ${l.name} (${l.phone}) ${set}: ` + arr.map((f, i) => `FU${i + 1}=${f.actual ? f.status : f.skipped ? "closed" : "pending"}`).join(" "));
  }
}
process.exit(0);
