// Lead FMS: take every pending follow-up of ONE caller off Today / Delayed Follow-ups (the steps are CLOSED, not deleted:
// calls already made stay in history, and nothing is removed from the database).
//
//   node leadfms/close-for-owner.mjs --owner "Paridhi"             dry run: shows what would be closed
//   node leadfms/close-for-owner.mjs --owner "Paridhi" --apply     does it
//   add  --workshop "utw"  to limit it to workshops whose name contains that text
//
// Lead calls (FU1-3) count for the lead's caller; Day 1 / 2 / 3 attendee calls for that day's caller.
// The lead is stamped with tmrClearedAt, the same mark "remove follow-ups" uses, so the automatic re-open jobs leave it alone.
import "dotenv/config";
import mongoose from "mongoose";

const arg = (k) => { const i = process.argv.indexOf("--" + k); return i < 0 ? null : process.argv[i + 1] ?? true; };
const apply = process.argv.includes("--apply"), owner = String(arg("owner") || "").trim().toLowerCase(), ws = String(arg("workshop") || "").trim().toLowerCase();
if (!owner || owner === "true") { console.error('Add --owner "Paridhi"'); process.exit(1); }

await mongoose.connect(process.env.MONGO_URI);
const S = await import("./utils/leadService.js");
const { Lead } = await import("./models/Lead.js");
const cfg = await S.getCfg(), now = new Date();

const ownerOf = (l, set) => String((set === "fus" ? l.assignedTo : l[`d${set[1]}Assigned`]) || "").trim().toLowerCase();
const leads = await Lead.find({ $or: [{ assignedTo: new RegExp(`^\\s*${owner.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`, "i") }, ...[1, 2, 3].map((d) => ({ [`d${d}Assigned`]: new RegExp(`^\\s*${owner.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`, "i") }))] }, "name phone workshop assignedTo d1Assigned d2Assigned d3Assigned fus d1Fus d2Fus d3Fus").lean();

const ops = [], byWs = {}, bySet = {}; let steps = 0;
for (const l of leads) {
  if (ws && !String(l.workshop || "").toLowerCase().includes(ws)) continue;
  const $set = {}; let n = 0;
  for (const set of S.ALLSETS) {
    if (ownerOf(l, set) !== owner) continue;
    (l[set] || []).forEach((f, i) => {
      if (f.actual || f.skipped || i >= S.planLen(cfg, set)) return;
      $set[`${set}.${i}.skipped`] = true; $set[`${set}.${i}.dueBy`] = null; n++;
      bySet[`${set} FU${i + 1}`] = (bySet[`${set} FU${i + 1}`] || 0) + 1;
    });
  }
  if (!n) continue;
  steps += n; byWs[l.workshop || "(none)"] = (byWs[l.workshop || "(none)"] || 0) + 1;
  $set.tmrClearedAt = now;
  ops.push({ updateOne: { filter: { _id: l._id }, update: { $set, $push: { trail: { at: now, type: "calls", text: `${n} pending follow-up call${n > 1 ? "s" : ""} removed from ${arg("owner")}'s list (admin script)`, by: "System" } } } } });
}
console.log(`Leads owned by "${owner}": ${leads.length}`);
console.log("Pending steps to close, by step:", JSON.stringify(bySet));
console.log("Leads affected, by workshop:", JSON.stringify(byWs));
console.log(`\n${steps} pending step(s) on ${ops.length} lead(s) ${apply ? "closed" : "would be closed (dry run: add --apply)"}`);
if (apply && ops.length) { for (let i = 0; i < ops.length; i += 500) await Lead.bulkWrite(ops.slice(i, i + 500)); S.bustProgress?.(); }
process.exit(0);
