// One-off cleanup: orders the desk AUTO-cancelled ("No response after 6 follow-ups (DNP)") that are still live in Shiprocket.
//   node cancel-auto-in-shiprocket.mjs            -> DRY RUN: only looks, shows what Shiprocket says about each order. Changes nothing.
//   node cancel-auto-in-shiprocket.mjs --live     -> cancels them in Shiprocket and writes the result in each order's history.
//   add  --limit 20  to try a few first.
// Safe to run again: orders already cancelled in Shiprocket are skipped, and orders cancelled by this script are not touched twice.
import "dotenv/config";
import mongoose from "mongoose";
import { createRequire } from "module";
const require = createRequire(import.meta.url);

const live = process.argv.includes("--live");
const li = process.argv.indexOf("--limit");
const limit = li > -1 ? Math.max(1, Number(process.argv[li + 1]) || 0) : 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await mongoose.connect(process.env.MONGO_URI);
const { DeskOrder } = require("./orders/src/models");
const client = require("./orders/src/services/shiprocketClient");
const { cancelInShiprocket } = require("./orders/src/services/deskService");
if (!(client.isConfigured() || client.isMock())) { console.error("Shiprocket is not set up: add SHIPROCKET_EMAIL and SHIPROCKET_PASSWORD to the backend .env"); process.exit(1); }

let q = DeskOrder.find({
  stage: "cancelled", "cancel.auto": true, "cancel.byName": "System", "cancel.reason": /No response after 6 follow-ups/i,
  "log.action": { $nin: ["shiprocket_cancel"] },
}).select("orderId cancel.at").sort({ "cancel.at": 1 }).lean();
if (limit) q = q.limit(limit);
const orders = await q;
console.log(`${live ? "LIVE" : "DRY RUN"}: ${orders.length} auto-cancelled order(s) to check in Shiprocket\n`);

const tally = {};
for (const o of orders) {
  let state; let note = "";
  try {
    if (live) { const r = await cancelInShiprocket(o.orderId); state = r.state; note = r.message || ""; }
    else {
      const f = await client.getOrderShipment(o.orderId);
      if (!f.found) { state = "not_found"; }
      else { const s = String(f.response.order.status || ""); state = /cancel/i.test(s) ? "already" : "would_cancel"; note = `Shiprocket status: ${s}`; }
    }
  } catch (e) { state = "failed"; note = e.message; if (e.code === "auth") { console.error("Shiprocket login failed: " + e.message); break; } }
  tally[state] = (tally[state] || 0) + 1;
  console.log(`#${o.orderId}  ${state}${note ? "  " + note : ""}`);
  await sleep(500); // be gentle with Shiprocket's rate limit
}
console.log("\nSummary:", tally);
if (!live) console.log("Nothing was changed. Run again with --live to cancel the 'would_cancel' orders in Shiprocket.");
process.exit(0);
