// One-off: orders cancelled in the app but still OPEN in Shopify.
//   node cancel-open-in-shopify.mjs            -> DRY RUN: lists what it would do, changes nothing.
//   node cancel-open-in-shopify.mjs --live     -> cancels in Shopify.   Optional: --only 3133,3134
//
// Cancels in Shopify ONLY when ALL of these hold (checked live against Shopify, not the local copy):
//   - order is cancelled in the app (DeskOrder.stage = cancelled)
//   - it is not a partial-payment original ("replaced by -C") and was not cancelled in Shopify by someone else
//   - Shopify shows it NOT cancelled, financial status PENDING (nothing paid, so no refund decision), fulfillment UNFULFILLED
// SKIPPED and listed for a person to review:
//   - FULFILLED in Shopify (probably shipped / handed to the courier: cancelling would not stop the parcel)
//   - PAID / PARTIALLY_PAID / PARTIALLY_REFUNDED (a refund is a money decision)
//   - partial-payment originals
// Copy to backend/ and run from there, same as shopify-status-check.mjs.
import "dotenv/config";
import mongoose from "mongoose";
import { createRequire } from "module";
const require = createRequire(import.meta.url);
const live = process.argv.includes("--live");
const oi = process.argv.indexOf("--only");
const only = oi > -1 ? String(process.argv[oi + 1] || "").split(",").map((x) => Number(x.trim().replace("#", ""))).filter((n) => Number.isInteger(n) && n > 0) : [];
if (oi > -1 && !only.length) { console.error("--only needs order numbers, e.g.  --only 3133  or  --only 3133,3134"); process.exit(1); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await mongoose.connect(process.env.MONGO_URI);
const { DeskOrder, ShopifyOrder } = require("./orders/src/models");
require("./orders/src/services/shopifyAuth"); // registers the stored "Connect Shopify" token
const SC = require("./orders/src/services/shopifyClient");

const scopes = SC.scopes ? SC.scopes().join(",") : "";
if (live && scopes && !/write_orders/.test(scopes)) { console.error(`Token has no write_orders scope (has: ${scopes}). Re-connect Shopify with write_orders first.`); process.exit(1); }

const orders = await DeskOrder.find({ stage: "cancelled", ...(only.length ? { orderId: { $in: only } } : {}) }).select("orderId cancel").sort({ orderId: 1 }).lean();
console.log(`${live ? "LIVE" : "DRY RUN"}: checking ${orders.length} cancelled order(s) in Shopify...\n`);

const tally = {};
const count = (k) => { tally[k] = (tally[k] || 0) + 1; };
for (const d of orders) {
  const tag = `#${d.orderId}`;
  const c = d.cancel || {};
  try {
    if (c.replaced) { count("skip_partial_original"); continue; }
    if (c.byName === "Shopify") { count("skip_cancelled_in_shopify_already"); continue; }
    const live1 = await SC.fetchByNumber(d.orderId);
    await sleep(300);
    if (!live1) { console.log(`${tag}  not found in Shopify`); count("not_found"); continue; }
    if (live1.cancelledAt) { count("already_cancelled"); continue; }
    const fin = String(live1.displayFinancialStatus || "").toUpperCase();
    const ful = String(live1.displayFulfillmentStatus || "").toUpperCase();
    if (/^(PAID|PARTIALLY_PAID|PARTIALLY_REFUNDED)$/.test(fin)) { console.log(`${tag}  REVIEW: ${fin}, cancel + refund by hand`); count("review_paid"); continue; }
    if (ful !== "UNFULFILLED") { console.log(`${tag}  REVIEW: ${fin}/${ful} in Shopify, check whether the parcel already shipped`); count("review_fulfilled"); continue; }
    console.log(`${tag}  ${live ? "cancelling" : "would cancel"} in Shopify (${fin}/${ful})`);
    if (live) {
      const r = await SC.cancelOrder(live1.id, { note: "Cancelled in Reminder Hub (cleanup)" });
      await ShopifyOrder.updateOne({ orderId: d.orderId }, { $set: { cancelledAt: new Date() } }).catch(() => {});
      await DeskOrder.updateOne({ orderId: d.orderId }, { $push: { log: { at: new Date(), by: "System", action: "shopify_cancel", stage: "", fu: "", label: r.already ? "Already cancelled in Shopify" : "Order cancelled in Shopify too (cleanup script)" } } }).catch(() => {});
      await sleep(500);
    }
    count(live ? "cancelled" : "would_cancel");
  } catch (e) { console.log(`${tag}  FAILED: ${e.message}`); count("failed"); if (e.code === "auth") break; }
}
console.log("\nSummary:", tally);
if (!live) console.log("Nothing was changed. Run again with --live to apply.");
process.exit(0);
