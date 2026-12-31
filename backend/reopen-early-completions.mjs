// Finds Master rows (today onward, IST) that were marked done BEFORE their own day, and reopens them.
// Run from the backend folder (MONGO_URI in .env):
//   node reopen-early-completions.mjs           -> only lists them, changes nothing
//   node reopen-early-completions.mjs --apply   -> reopens them
import "dotenv/config";
import mongoose from "mongoose";
import TaskInstance from "./models/TaskInstance.js";
import "./models/Doer.js";
import "./models/Task.js";
import { istDayStart, isBeforeTaskDay } from "./utils/taskDay.js";

const apply = process.argv.includes("--apply");
await mongoose.connect(process.env.MONGO_URI || "mongodb://127.0.0.1:27017/reminder_list", { serverSelectionTimeoutMS: 10_000 });

const rows = await TaskInstance.find({ planned: { $gte: istDayStart(new Date()) }, actual: { $ne: null } })
  .select("-submission.image").populate("doer", "name").populate("task", "taskName").sort({ planned: 1 });
const early = rows.filter((r) => isBeforeTaskDay(r.actual, r.planned));
const ist = (d) => d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata" });

for (const r of early) {
  console.log(`${r.doer?.name} | ${r.task?.taskName} | due ${ist(r.planned)} | marked ${ist(r.actual)} by ${r.submission?.by || "admin"}`);
}
console.log(`\n${rows.length} completed row(s) from today onward, ${early.length} marked before their day.`);

if (apply) {
  for (const r of early) {
    await TaskInstance.updateOne(
      { _id: r._id },
      { $set: { actual: null, status: r.planned < new Date() ? "Delayed" : "Pending", "submission.state": "none" } }
    );
  }
  console.log(`Reopened ${early.length} row(s).`);
} else if (early.length) {
  console.log("Nothing changed. Run again with --apply to reopen them.");
}
await mongoose.disconnect();
