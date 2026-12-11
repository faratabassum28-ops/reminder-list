// READ-ONLY: who cancelled each order and why, read from the order's own log (kept even after the order was brought back to Dispatch).
//   node cancel-history.mjs 3122 3145 3152 ...
import "dotenv/config";
import mongoose from "mongoose";
import { createRequire } from "module";
const require = createRequire(import.meta.url);
const nums = process.argv.slice(2).map((x) => Number(String(x).replace("#", ""))).filter((n) => Number.isInteger(n) && n > 0);
if (!nums.length) { console.error("Usage: node cancel-history.mjs 3122 3145 ..."); process.exit(1); }
await mongoose.connect(process.env.MONGO_URI);
const { DeskOrder, FlowEvent } = require("./orders/src/models");
const docs = await DeskOrder.find({ orderId: { $in: nums } }).select("orderId stage log").lean();
const evs = await FlowEvent.find({ orderId: { $in: nums }, action: { $in: ["cancel", "auto_cancel"] } }).sort({ at: 1 }).lean();
const clip = (s, n = 100) => String(s || "").replace(/\s+/g, " ").slice(0, n);
const stamp = (d) => (d ? new Date(d).toISOString().slice(0, 16).replace("T", " ") + " UTC" : "?");
for (const n of nums) {
  const d = docs.find((x) => x.orderId === n);
  if (!d) { console.log(`#${n}  not found in the app`); continue; }
  const cancels = (d.log || []).filter((l) => /cancel/i.test(`${l.action || ""} ${l.label || ""}`) && !/(brought back|restor|reopen|cancelled in (shiprocket|shopify|shipway) too|not cancelled in|in shiprocket too|in shopify too)/i.test(`${l.action || ""} ${l.label || ""}`)); // skip the "brought back" entries: they mention "Cancelled" too
  const e = cancels[cancels.length - 1];
  if (e) { console.log(`#${n}  ${stamp(e.at)}  ${/auto/i.test(`${e.by} ${e.action} ${e.via}`) ? "AUTO (system)" : e.by || "?"}  | ${clip(e.label)}${e.reason ? `  | reason: ${clip(e.reason, 60)}` : ""}${cancels.length > 1 ? `  | (${cancels.length} cancel entries)` : ""}`); continue; }
  const f = evs.filter((x) => x.orderId === n).pop();
  if (f) { console.log(`#${n}  ${stamp(f.at)}  ${f.action === "auto_cancel" ? "AUTO (system)" : f.byName || "?"}  | ${clip(f.label)}  | reason: ${f.reasonKey || "-"}`); continue; }
  console.log(`#${n}  no cancel entry found (log has ${(d.log || []).length} entries)`);
}
process.exit(0);
