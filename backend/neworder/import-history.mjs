// One-time import of the sheet history.
//   npm run import:neworder -- path/to/new-order-history.json                     (dry run: only shows counts)
//   npm run import:neworder -- path/to/new-order-history.json --apply             (writes to the database)
//   ... --close-before=2026-11-01   records made before that date come in as closed, so old untouched rows do not show as overdue
import "dotenv/config";
import { readFileSync } from "node:fs";
import mongoose from "mongoose";
import { readExport } from "./history.js";
import { NoRecord } from "./models.js";
import { addRecord, setCfg, getCfg } from "./service.js";
import { PIPELINES } from "./pipelines.js";

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith("--"));
const apply = args.includes("--apply");
const cut = args.find((a) => a.startsWith("--close-before="))?.split("=")[1];
if (!file) { console.error("Give the path of new-order-history.json"); process.exit(1); }
if (cut && Number.isNaN(Date.parse(cut))) { console.error("--close-before must look like 2026-11-01"); process.exit(1); }

const data = JSON.parse(readFileSync(file, "utf8"));
const { records, holidays, problems } = readExport(data);
if (cut) for (const r of records) if (r.state === "open" && r.ts < new Date(`${cut}T00:00:00+05:30`)) Object.assign(r, { state: "done", due: null, closedAt: new Date(), lastStatus: r.lastStatus || "Archived" });

for (const p of PIPELINES) {
  const mine = records.filter((r) => r.pipeline === p.id);
  const open = mine.filter((r) => r.state === "open");
  console.log(`${p.name.padEnd(28)} ${String(mine.length).padStart(5)} records · ${open.length} open · ${open.filter((r) => r.due < new Date()).length} overdue`);
}
console.log(`Holidays: ${holidays.length}`);
if (problems.length) console.log(`\n${problems.length} row(s) could not be read:\n  ${problems.slice(0, 20).join("\n  ")}`);
if (!apply) { console.log("\nDry run. Nothing was written. Add --apply to import."); process.exit(0); }

await mongoose.connect(process.env.MONGO_URI || "mongodb://127.0.0.1:27017/reminder_list");
await NoRecord.init();
const cfg = await getCfg();
let added = 0;
for (const r of records) {
  const made = await addRecord(r.pipeline, r, { cfg, ts: r.ts, anchor: r.anchor, dedupeKey: r.dedupeKey });
  if (!made) continue;
  const { pipeline, step, due, state, lastStatus, checks, log, closedAt } = r;
  made.set({ pipeline, step, due, state, lastStatus, checks, log, closedAt });
  await made.save();
  added++;
}
await setCfg({ holidays: [...new Set([...cfg.holidays, ...holidays])].sort(), bookingFrom: cfg.bookingFrom || new Date(data.exportedAt).toISOString() });
console.log(`\nImported ${added} record(s); ${records.length - added} were already there.`);
await mongoose.disconnect();
