// One-off: orders cancelled in the LAST 7 DAYS.
//   LOW Shiprocket RTO risk  -> brought back to the Dispatch queue (Generate label).
//   everything else          -> stays cancelled, and is cancelled in Shiprocket and Shopify too (so all three systems agree).
//   node recancel-sweep.mjs              -> DRY RUN: only lists what it would do. Changes nothing.
//   node recancel-sweep.mjs --live       -> does it.   Optional: --days 7  --limit 20
// NOT touched (stay cancelled, nothing sent anywhere): cancelled in Shopify by someone else, partial-payment originals ("replaced by -C"), orders with no risk level.
// A low-risk order that is already cancelled in Shiprocket or Shopify CANNOT be reopened by this app (Shopify cancels are final): it is still brought back here
// but listed as "NEEDS RE-CREATE" so the team re-creates it in Shopify / Shiprocket. The dry run shows those first.
import "dotenv/config";
import mongoose from "mongoose";
import { createRequire } from "module";
const require = createRequire(import.meta.url);
const live = process.argv.includes("--live");
const arg = (n, d) => { const i = process.argv.indexOf(n); return i > -1 ? Number(process.argv[i + 1]) || d : d; };
const days = arg("--days", 7); const limit = arg("--limit", 0);
const oi = process.argv.indexOf("--only"); const only = oi > -1 ? String(process.argv[oi + 1] || "").split(",").map((x) => Number(x.trim().replace("#", ""))).filter((n) => Number.isInteger(n) && n > 0) : [];
if (oi > -1 && !only.length) { console.error("--only needs order numbers, e.g.  --only 3427  or  --only 3427,3446"); process.exit(1); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await mongoose.connect(process.env.MONGO_URI);
const { DeskOrder, ShopifyOrder } = require("./orders/src/models");
const svc = require("./orders/src/services/deskService");
const SR = require("./orders/src/services/shiprocketClient");
require("./orders/src/services/shopifyAuth"); // registers the stored "Connect Shopify" token, same as the live server (without it the script only tries the client-credentials login, which fails for stores outside the Dev Dashboard organization)

const since = new Date(Date.now() - days * 864e5);
let q = DeskOrder.find({ stage: "cancelled", "cancel.at": { $gte: since }, ...(only.length ? { orderId: { $in: only } } : {}) }).select("orderId cancel rtoRisk").sort({ "cancel.at": 1 }).lean();
if (limit) q = q.limit(limit);
const orders = await q;
console.log(`${live ? "LIVE" : "DRY RUN"}: ${orders.length} order(s) cancelled in the last ${days} days\n`);

const tally = {};
const count = (k) => { tally[k] = (tally[k] || 0) + 1; };
for (const d of orders) {
  const c = d.cancel || {};
  const risk = d.rtoRisk && d.rtoRisk.level;
  const tag = `#${d.orderId}`;
  try {
    if (c.byName === "Shopify" || c.replaced) { console.log(`${tag}  keep cancelled (${c.replaced ? "partial-payment original" : "cancelled in Shopify by someone else"})`); count("keep_special"); continue; }
    if (risk === "low") {
      const so = await ShopifyOrder.findOne({ orderId: d.orderId }).select("cancelledAt").lean();
      let srCancelled = false; let srNote = "";
      if (SR.isConfigured()) { try { const f = await SR.getOrderShipment(d.orderId); if (f.found) srCancelled = /cancel/i.test(String(f.response.order.status || "")); else srNote = "not in Shiprocket"; } catch (e) { srNote = `Shiprocket check failed: ${e.message}`; } }
      const needs = (so && so.cancelledAt) || srCancelled;
      console.log(`${tag}  LOW risk -> back to Dispatch${needs ? `  *** NEEDS RE-CREATE (${so && so.cancelledAt ? "cancelled in Shopify" : ""}${so && so.cancelledAt && srCancelled ? " + " : ""}${srCancelled ? "cancelled in Shiprocket" : ""}) ***` : ""}${srNote ? `  (${srNote})` : ""}`);
      if (live) await svc.restoreToDispatch(d.orderId, { id: "system", name: "System" }, "low RTO risk" + (needs ? "; already cancelled in Shopify/Shiprocket: re-create it there" : ""));
      count(needs ? "back_needs_recreate" : "back_to_dispatch");
    } else {
      console.log(`${tag}  keep cancelled (risk: ${risk || "unknown"}) -> cancel in Shiprocket + Shopify`);
      if (live) { const r = await svc.propagateCancel(d.orderId); console.log(`        Shipway:${r.shipway && r.shipway.state || "-"}  Shiprocket:${r.shiprocket.state}  Shopify:${r.shopify.state}`); }
      count("stay_cancelled");
    }
  } catch (e) { console.log(`${tag}  FAILED: ${e.message}`); count("failed"); if (e.code === "auth") break; }
  if (live) await sleep(500);
}
console.log("\nSummary:", tally);
if (!live) console.log("Nothing was changed. Run again with --live to apply.");
process.exit(0);
