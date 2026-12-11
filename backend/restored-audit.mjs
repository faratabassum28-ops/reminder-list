// READ-ONLY audit of the orders the "low RTO risk" sweep brought back to Dispatch: why was each one cancelled in the first place, and where is it now?
//   node restored-audit.mjs            full list + summary
//   node restored-audit.mjs --csv      also writes restored-audit.csv
import "dotenv/config";
import mongoose from "mongoose";
import { createRequire } from "module";
import fs from "fs";
const require = createRequire(import.meta.url);
await mongoose.connect(process.env.MONGO_URI);
const { DeskOrder } = require("./orders/src/models");
const docs = await DeskOrder.find({ log: { $elemMatch: { action: "restore", label: /low RTO risk/i } } }).select("orderId stage log").lean();
const follow = /(brought back|restor|reopen|cancelled in (shiprocket|shopify|shipway) too|not cancelled in|in shiprocket too|in shopify too|tag .team-cancelled)/i;
const stamp = (d) => (d ? new Date(d).toISOString().slice(0, 16).replace("T", " ") : "?");
const rows = []; const tally = {};
for (const d of docs.sort((a, b) => a.orderId - b.orderId)) {
  const log = d.log || [];
  const ri = log.map((l) => l.action === "restore" && /low RTO risk/i.test(l.label || "")).lastIndexOf(true);
  const before = log.slice(0, ri);
  const c = before.filter((l) => /cancel/i.test(`${l.action || ""} ${l.label || ""}`) && !follow.test(`${l.action || ""} ${l.label || ""}`)).pop();
  let why = "unknown";
  if (c) why = /auto-?cancel|\bdnp\b/i.test(`${c.label || ""}`) && /auto/i.test(`${c.label || ""}`) ? "AUTO: no response (DNP)" : /Cancelled in Shopify/i.test(c.reason || c.label || "") ? "Shopify cancel" : c.reason ? `person (${c.by || "?"}): ${c.reason}` : `other: ${String(c.label || "").slice(0, 50)}`;
  const key = why.replace(/\(.*?\):/, "").trim();
  tally[key] = (tally[key] || 0) + 1;
  const row = { orderId: d.orderId, now: d.stage, why, cancelled: stamp(c && c.at), restored: stamp(log[ri] && log[ri].at) };
  rows.push(row);
  console.log(`#${row.orderId}  now: ${row.now.padEnd(10)}  | was cancelled: ${row.why}  (${row.cancelled})`);
}
console.log(`\n${rows.length} order(s) were brought back by the low-RTO-risk sweep.\nWhy they were cancelled originally:`);
console.log(tally);
const stillQueued = rows.filter((r) => r.now === "dispatch").length;
console.log(`Still sitting in the Dispatch queue now: ${stillQueued}`);
if (process.argv.includes("--csv")) { fs.writeFileSync("restored-audit.csv", "order,stage_now,why_cancelled,cancelled_at,restored_at\n" + rows.map((r) => [r.orderId, r.now, `"${r.why.replace(/"/g, "'")}"`, r.cancelled, r.restored].join(",")).join("\n") + "\n"); console.log("Saved restored-audit.csv"); }
process.exit(0);
