// One-time cleanup, safe to re-run.
//
//   1. Reminder List + Workshop PMS: every task owned by Siddhi is given to Pratham
//      (pratham.mysoulschool@gmail.com). A Doer record for Pratham is created if missing.
//        - Task List: default assignee Siddhi -> Pratham
//        - Master (reminders): Siddhi's NOT-yet-done rows -> Pratham
//        - Workshop tasks: Siddhi's NOT-yet-done tasks -> Pratham
//        - Workshop task-list templates (UTW / ICP / R12 / THW): Siddhi -> Pratham, so new workshops follow
//      Already-completed rows stay with Siddhi (that's her history and her score).
//      Add --include-done to move completed rows as well.
//
//   2. Workshop PMS only: every task whose Task Owner is Aravind is deleted
//      (with its task-done form response), and Aravind is removed from the
//      workshop task-list templates so newly approved workshops don't bring those tasks back.
//      The Reminder List is NOT touched for Aravind.
//
//   npm run fix:siddhi-aravind            -> dry run, shows what WOULD change
//   npm run fix:siddhi-aravind -- --yes   -> does it
import "dotenv/config";
import mongoose from "mongoose";
import Doer from "./models/Doer.js";
import Task from "./models/Task.js";
import TaskInstance from "./models/TaskInstance.js";
import Workshop from "./models/Workshop.js";
import WorkshopTask from "./models/WorkshopTask.js";
import WorkshopTemplate from "./models/WorkshopTemplate.js";
import WorkshopResponse from "./models/WorkshopResponse.js";
import { cacheDel } from "./utils/cache.js";

const MONGO_URI = process.env.MONGO_URI || "mongodb://127.0.0.1:27017/reminder_list";
const args = new Set(process.argv.slice(2));
const YES = args.has("--yes");
const INCLUDE_DONE = args.has("--include-done");
const PRATHAM_EMAIL = "pratham.mysoulschool@gmail.com";
const say = (verb, n, what) => console.log(`  ${YES ? verb : `would ${verb}`} ${String(n).padStart(6)}  ${what}`);

await mongoose.connect(MONGO_URI);
console.log(`Connected to ${MONGO_URI}${YES ? "" : "   (DRY RUN — nothing is changed)"}\n`);

// ---------------------------------------------------------------- people ----
const siddhis = await Doer.find({ $or: [{ name: /^siddhi\b/i }, { email: /^siddhi/i }] }).lean();
const aravinds = await Doer.find({ $or: [{ name: /^aravind\b/i }, { email: /^aravind/i }] }).lean();
console.log(`Siddhi doer records: ${siddhis.map((d) => d.email).join(", ") || "none"}`);
console.log(`Aravind doer records: ${aravinds.map((d) => d.email).join(", ") || "none"}\n`);

let pratham = await Doer.findOne({ email: PRATHAM_EMAIL });
if (!pratham) {
  const model = siddhis[0];
  console.log(`Pratham has no Doer record yet — ${YES ? "creating" : "would create"} one (${PRATHAM_EMAIL}).`);
  if (YES) {
    pratham = await Doer.create({
      name: "Pratham",
      email: PRATHAM_EMAIL,
      department: model?.department || "Marketing",
      buddyEmails: model?.buddyEmails || [],
    });
  } else {
    pratham = { _id: new mongoose.Types.ObjectId(), name: "Pratham", email: PRATHAM_EMAIL, department: model?.department || "Marketing", buddyEmails: model?.buddyEmails || [] };
  }
}
const prathamBuddy = pratham.buddyEmails?.[0] || "";

// ------------------------------------------------- 1. Siddhi -> Pratham ----
console.log("\n1) Siddhi's tasks -> Pratham");
const sIds = siddhis.map((d) => d._id);
const sEmails = siddhis.map((d) => d.email);
const sNames = [...new Set(siddhis.map((d) => d.name))];

if (sIds.length) {
  const nTasks = await Task.countDocuments({ defaultAssignee: { $in: sIds } });
  const instFilter = { doer: { $in: sIds }, ...(INCLUDE_DONE ? {} : { actual: null }) };
  const nInst = await TaskInstance.countDocuments(instFilter);
  const wsMatch = { $or: [{ doer: { $in: sIds } }, { ownerEmail: { $in: sEmails } }, { owner: /^siddhi\b/i }] };
  const wsFilter = { ...wsMatch, ...(INCLUDE_DONE ? {} : { actual: null }) };
  const nWs = await WorkshopTask.countDocuments(wsFilter);

  say("move", nTasks, "Task List catalog rows (default assignee)");
  say("move", nInst, `Master reminders${INCLUDE_DONE ? " (incl. completed)" : " (not yet done)"}`);
  say("move", nWs, `Workshop tasks${INCLUDE_DONE ? " (incl. completed)" : " (not yet done)"}`);

  if (YES) {
    await Task.updateMany({ defaultAssignee: { $in: sIds } }, { $set: { defaultAssignee: pratham._id } });
    await TaskInstance.updateMany(instFilter, { $set: { doer: pratham._id } });
    await WorkshopTask.updateMany(wsFilter, {
      $set: { doer: pratham._id, owner: pratham.name, ownerEmail: pratham.email, department: pratham.department, buddyEmail: prathamBuddy },
    });
  }
} else {
  console.log("  no Siddhi doer record found — nothing to move in the Reminder List");
}

// Workshop task-list templates (so workshops approved from now on go to Pratham).
const templates = await WorkshopTemplate.find();
let tplSiddhi = 0;
for (const t of templates) {
  let touched = false;
  for (const item of t.tasks) {
    const isSiddhi = (item.doer && sIds.some((id) => String(id) === String(item.doer))) || /^siddhi\b/i.test(item.ownerName || "");
    if (isSiddhi) { item.doer = pratham._id; item.ownerName = pratham.name; tplSiddhi += 1; touched = true; }
  }
  if (touched && YES) await t.save();
}
say("move", tplSiddhi, "workshop task-list template rows");

// -------------------------------- 2. Aravind: delete Workshop PMS tasks ----
console.log("\n2) Aravind's Workshop PMS tasks -> removed");
const aIds = aravinds.map((d) => d._id);
const aEmails = aravinds.map((d) => d.email);
const aFilter = { $or: [{ doer: { $in: aIds } }, { ownerEmail: { $in: aEmails } }, { owner: /^aravind\b/i }] };
const aTasks = await WorkshopTask.find(aFilter).select("_id workshop").lean();
const aTaskIds = aTasks.map((t) => t._id);
const aWorkshops = [...new Set(aTasks.map((t) => String(t.workshop)))];
const nResp = await WorkshopResponse.countDocuments({ task: { $in: aTaskIds } });
say("delete", aTasks.length, `workshop tasks (across ${aWorkshops.length} workshops)`);
say("delete", nResp, "task-done form responses of those tasks");

if (YES && aTaskIds.length) {
  await WorkshopResponse.deleteMany({ task: { $in: aTaskIds } });
  await WorkshopTask.deleteMany({ _id: { $in: aTaskIds } });
  for (const wid of aWorkshops) {
    await Workshop.updateOne({ _id: wid }, { $set: { tasksGenerated: await WorkshopTask.countDocuments({ workshop: wid }) } });
  }
}

let tplAravind = 0;
const freshTemplates = YES ? await WorkshopTemplate.find() : templates;
for (const t of freshTemplates) {
  const keep = t.tasks.filter((item) => {
    const isAravind = (item.doer && aIds.some((id) => String(id) === String(item.doer))) || /^aravind\b/i.test(item.ownerName || "");
    if (isAravind) tplAravind += 1;
    return !isAravind;
  });
  if (YES && keep.length !== t.tasks.length) { t.tasks = keep; await t.save(); }
}
say("delete", tplAravind, "workshop task-list template rows (so new workshops don't recreate them)");

// ----------------------------------------------------------------- done ----
if (YES) {
  await cacheDel("*");
  console.log("\nDone. Restart the backend (or wait a minute) and hard-refresh the browser.");
  console.log(`Reminder: Pratham can only tick off tasks after signing in with a User account for ${PRATHAM_EMAIL} (Users page).`);
} else {
  console.log("\nDry run only — nothing was changed. Run again with --yes to apply.");
}
await mongoose.disconnect();
process.exit(0);
