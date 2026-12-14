// READ-ONLY: who/what cancelled these orders, and when.  Changes nothing.
//   node why-cancelled.mjs 4038,4018,3994          -> one line per order: who cancelled it, why, risk, how many "did not pick up"
//   node why-cancelled.mjs                         -> only the totals for the last 30 days: auto-cancelled by the system vs cancelled by a person
import "dotenv/config";
import mongoose from "mongoose";
import { createRequire } from "module";
const require = createRequire(import.meta.url);
await mongoose.connect(process.env.MONGO_URI);
const { DeskOrder } = require("./orders/src/models");
const ids = String(process.argv[2] || "").split(",").map((x) => Number(x.trim().replace("#", ""))).filter((n) => Number.isInteger(n) && n > 0);
const fmt = (d) => (d ? new Date(d).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", hour12: false }) : "-");
if (ids.length) {
  const rows = await DeskOrder.find({ orderId: { $in: ids } }).select("orderId stage cancel rtoRisk dnpCount log").lean();
  for (const d of rows.sort((a, b) => ids.indexOf(a.orderId) - ids.indexOf(b.orderId))) {
    const c = d.cancel || {};
    console.log(`#${d.orderId}  stage:${d.stage}  risk:${(d.rtoRisk && d.rtoRisk.level) || "unknown"}  noAnswers:${d.dnpCount || 0}${c.byName ? `  CANCEL RECORD: by ${c.byName}${c.auto ? " (AUTO)" : ""} at ${fmt(c.at)}: ${c.reason || "-"}` : ""}`);
    // Bringing an order back to Dispatch clears its cancel record, but the history (log) keeps every step. Show the cancel steps.
    const steps = (d.log || []).filter((e) => e.action === "cancel" || /cancel/i.test(e.label || ""));
    if (!steps.length) console.log("        (no cancel step found in the history)");
    for (const e of steps.slice(-3)) console.log(`        ${fmt(e.at)}  by ${e.by || "-"}  [${e.action || "-"}]  ${e.label || ""}`);
  }
  const missing = ids.filter((i) => !rows.some((r) => r.orderId === i)); if (missing.length) console.log("not found:", missing.join(", "));
}
const since = new Date(Date.now() - 30 * 864e5);
const agg = await DeskOrder.aggregate([{ $match: { stage: "cancelled", "cancel.at": { $gte: since } } }, { $group: { _id: { by: "$cancel.byName", auto: "$cancel.auto", risk: "$rtoRisk.level" }, n: { $sum: 1 } } }, { $sort: { n: -1 } }]);
console.log("\nCancelled in the last 30 days, grouped (who / auto / risk):");
for (const g of agg) console.log(`  ${String(g._id.by || "-").padEnd(14)} ${g._id.auto ? "AUTO  " : "manual"} risk:${String(g._id.risk || "unknown").padEnd(8)} ${g.n}`);
process.exit(0);
