// Read-only: shows which database holds the Sales FMS leads and how many calls carry each status. Changes nothing.
// Run from the backend folder:  node peek-db.mjs      (MONGO_URI must be set in this window)
import "dotenv/config";
import mongoose from "mongoose";

await mongoose.connect(process.env.MONGO_URI, { serverSelectionTimeoutMS: 10_000 });
let names = [];
try { names = (await mongoose.connection.db.admin().listDatabases()).databases.map((d) => d.name).filter((n) => !["admin", "local", "config"].includes(n)); }
catch { names = ["mysoul_salesfms", "mysoul_leadfms", "lead_fms", "reminder_list", "test"]; console.log("(cannot list databases, trying common names)"); }

for (const n of names) {
  const d = mongoose.connection.useDb(n, { useCache: true }).db;
  const has = (await d.listCollections({ name: "leads" }).toArray()).length;
  if (!has) { console.log(`${n}: no "leads" collection`); continue; }
  const total = await d.collection("leads").countDocuments();
  console.log(`\n${n}: ${total} leads`);
  for (const set of ["fus", "d1Fus", "d2Fus", "d3Fus"]) {
    const rows = await d.collection("leads").aggregate([
      { $unwind: `$${set}` }, { $match: { [`${set}.actual`]: { $ne: null } } },
      { $group: { _id: `$${set}.status`, n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: 12 },
    ]).toArray();
    if (rows.length) console.log(`  ${set}: ` + rows.map((r) => `${r._id || "(none)"}=${r.n}`).join(", "));
  }
  const cfg = await d.collection("leadconfigs").findOne({ _id: "main" }).catch(() => null);
  if (cfg) console.log(`  saved Auto-close statuses: ${(cfg.v?.closeStatuses || []).join(", ") || "(none saved)"}`);
}
await mongoose.disconnect();
