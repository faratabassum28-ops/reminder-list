// READ-ONLY: who/what cancelled these orders in the app, and when.   node cancel-info.mjs 3788 3941 3813 3557 3808 3737
import "dotenv/config";
import mongoose from "mongoose";
import { createRequire } from "module";
const require = createRequire(import.meta.url);
const nums = process.argv.slice(2).map((x) => Number(String(x).replace("#", ""))).filter((n) => Number.isInteger(n) && n > 0);
if (!nums.length) { console.error("Usage: node cancel-info.mjs 3788 3941 ..."); process.exit(1); }
await mongoose.connect(process.env.MONGO_URI);
const { DeskOrder } = require("./orders/src/models");
const rows = await DeskOrder.find({ orderId: { $in: nums } }).select("orderId stage cancel").lean();
for (const n of nums) {
  const o = rows.find((r) => r.orderId === n);
  if (!o) { console.log(`#${n}  not found in the app`); continue; }
  const c = o.cancel || {};
  console.log(`#${n}  stage: ${o.stage}  | cancelled ${c.at ? new Date(c.at).toISOString().slice(0, 16).replace("T", " ") + " UTC" : "?"}  by: ${c.auto ? "AUTO (system)" : c.byName || "?"}  | reason: ${c.reason || "-"}${c.note ? `  | note: ${c.note}` : ""}  | from stage: ${c.fromStage || "-"}${c.replaced ? "  | replaced" : ""}`);
}
process.exit(0);
