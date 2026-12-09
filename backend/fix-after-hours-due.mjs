// One-off: orders placed after 6 PM IST that are still waiting for their FIRST follow-up but got a due time on that same evening.
// They show "overdue" the next morning and count against the day they arrived. This moves their due time to 9 AM the next day.
//   node fix-after-hours-due.mjs          -> DRY RUN        node fix-after-hours-due.mjs --live -> applies
import "dotenv/config";
import mongoose from "mongoose";
import { createRequire } from "module";
const require = createRequire(import.meta.url);
const live = process.argv.includes("--live");
await mongoose.connect(process.env.MONGO_URI);
const { DeskOrder } = require("./orders/src/models");
const { deferAfterHours } = require("./orders/src/lib/afterHours");
const docs = await DeskOrder.find({ stage: "confirm", fuNo: 1, dueAt: { $ne: null }, orderAt: { $ne: null }, log: { $not: { $elemMatch: { action: { $in: ["dnp", "confirm", "cancel", "partial_paid"] } } } } }).select("orderId orderAt dueAt").lean();
let n = 0;
for (const d of docs) {
  const want = deferAfterHours(new Date(d.dueAt));
  if (want.getTime() === new Date(d.dueAt).getTime()) continue;
  n++; console.log(`#${d.orderId}  due ${new Date(d.dueAt).toISOString()} -> ${want.toISOString()}`);
  if (live) await DeskOrder.updateOne({ orderId: d.orderId }, { $set: { dueAt: want } });
}
console.log(`${live ? "Updated" : "Would update"} ${n} order(s).`);
process.exit(0);
