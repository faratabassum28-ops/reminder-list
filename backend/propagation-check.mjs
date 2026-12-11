// READ-ONLY: what happened in Shiprocket / Shopify / Shipway for the orders cancelled in the last few hours.
//   node propagation-check.mjs            (default: cancels logged in the last 3 hours)
//   node propagation-check.mjs --hours 6  --list  (also prints every order and its result lines)
import "dotenv/config";
import mongoose from "mongoose";
import { createRequire } from "module";
const require = createRequire(import.meta.url);
const hi = process.argv.indexOf("--hours");
const hours = hi > -1 ? Number(process.argv[hi + 1]) || 3 : 3;
const since = new Date(Date.now() - hours * 3600 * 1000);
await mongoose.connect(process.env.MONGO_URI);
const { DeskOrder } = require("./orders/src/models");
const docs = await DeskOrder.find({ "log.at": { $gte: since } }).select("orderId stage log").lean();
const tally = {}; const per = [];
for (const d of docs) {
  const lines = (d.log || []).filter((l) => new Date(l.at) >= since && /(shiprocket|shopify|shipway)/i.test(`${l.action || ""} ${l.label || ""}`));
  if (!lines.length) continue;
  for (const l of lines) { const k = String(l.label || l.action).replace(/#?\d{3,}/g, "N").slice(0, 120); tally[k] = (tally[k] || 0) + 1; }
  per.push({ id: d.orderId, stage: d.stage, lines: lines.map((l) => String(l.label || l.action).slice(0, 110)) });
}
console.log(`Orders with a Shiprocket / Shopify / Shipway result in the last ${hours}h: ${per.length}\n`);
console.log(tally);
if (process.argv.includes("--list")) { console.log(""); for (const p of per.sort((a, b) => a.id - b.id)) console.log(`#${p.id} [${p.stage}]\n   ${p.lines.join("\n   ")}`); }
process.exit(0);
