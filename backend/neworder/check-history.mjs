// Read-only: compares the sheet export with what is in the database.
//   node neworder/check-history.mjs path/to/new-order-history.json
import "dotenv/config";
import { readFileSync } from "node:fs";
import mongoose from "mongoose";
import { readExport, archiveRows } from "./history.js";
import { NoRecord, NoSheetRow } from "./models.js";
import { PIPELINES } from "./pipelines.js";

const data = JSON.parse(readFileSync(process.argv[2], "utf8"));
const { records, problems } = readExport(data);
const archive = archiveRows(data.tabs);

await mongoose.connect(process.env.MONGO_URI || "mongodb://127.0.0.1:27017/reminder_list");
console.log(`Database: ${mongoose.connection.host}/${mongoose.connection.name}`);
let bad = problems.length;
for (const p of PIPELINES) {
  const mine = records.filter((r) => r.pipeline === p.id);
  const found = await NoRecord.find({ dedupeKey: { $in: mine.map((r) => r.dedupeKey) } }, "dedupeKey log").lean();
  const logs = new Map(found.map((r) => [r.dedupeKey, r.log?.length || 0]));
  const short = mine.filter((r) => logs.has(r.dedupeKey) && logs.get(r.dedupeKey) < r.log.length).length;
  console.log(`${p.name.padEnd(28)} sheet ${mine.length} | in database ${found.length} | history missing ${short}`);
  bad += mine.length - found.length + short;
}
console.log("\nRaw rows:");
for (const tab of Object.keys(data.tabs)) {
  const want = archive.filter((r) => r.tab === tab).length;
  const have = await NoSheetRow.countDocuments({ tab });
  if (want !== have) bad++;
  console.log(`  ${tab.padEnd(32)} sheet ${want} | database ${have}`);
}
console.log(bad ? `\nNOT COMPLETE: ${bad} item(s) to look at.` : "\nCounts match.");
await mongoose.disconnect();
