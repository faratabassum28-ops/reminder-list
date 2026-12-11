// Run the cancelled-orders sweep by hand. The logic lives in orders/src/services/recancelSweep.js (the server also runs it weekly, see the top of that file).
//   LOW Shiprocket RTO risk  -> brought back to the Dispatch queue (Generate label).
//   everything else          -> stays cancelled, and is cancelled in Shiprocket and Shopify too.
//   node recancel-sweep.mjs              -> DRY RUN: only lists what it would do. Changes nothing.
//   node recancel-sweep.mjs --live       -> does it.   Optional: --days 7  --limit 20  --only 3427,3446
import "dotenv/config";
import mongoose from "mongoose";
import { createRequire } from "module";
const require = createRequire(import.meta.url);
const live = process.argv.includes("--live");
const arg = (n, d) => { const i = process.argv.indexOf(n); return i > -1 ? Number(process.argv[i + 1]) || d : d; };
const days = arg("--days", 7); const limit = arg("--limit", 0);
const oi = process.argv.indexOf("--only"); const only = oi > -1 ? String(process.argv[oi + 1] || "").split(",").map((x) => Number(x.trim().replace("#", ""))).filter((n) => Number.isInteger(n) && n > 0) : [];
if (oi > -1 && !only.length) { console.error("--only needs order numbers, e.g.  --only 3427  or  --only 3427,3446"); process.exit(1); }

await mongoose.connect(process.env.MONGO_URI);
require("./orders/src/services/shopifyAuth"); // registers the stored "Connect Shopify" token, same as the live server
const sweep = require("./orders/src/services/recancelSweep");
const r = await sweep.run({
  live, days, limit, only,
  onStart: (n) => console.log(`${live ? "LIVE" : "DRY RUN"}: ${n} order(s) cancelled in the last ${days} days\n`),
  onLine: (s) => console.log(s),
});
console.log("\nSummary:", r.tally);
if (!live) console.log("Nothing was changed. Run again with --live to apply.");
process.exit(0);
