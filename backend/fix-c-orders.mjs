// One-off: orders that were CLONED in Shiprocket and carry a "-C" on their order id (1300-C).
// For each one: find the real Shopify order (#1300) and make Shopify show what Shiprocket shows NOW:
//   Shiprocket CANCELLED                       -> cancel the Shopify order (unpaid orders only; paid ones are listed for a manual refund)
//   Shiprocket shipped / in transit / delivered -> fulfil the Shopify order with the AWB and courier
//   Shiprocket RTO / returned                   -> add the Shopify tag "shiprocket-rto" (nothing else changes)
//   anything earlier (new, AWB assigned, pickup scheduled) -> no change, listed only
//   node fix-c-orders.mjs             -> DRY RUN: lists every -C order, what Shiprocket says and what would be done. Changes nothing.
//   node fix-c-orders.mjs --live      -> does it in Shopify.     Optional: --pages 30 (how many pages of 100 Shiprocket orders to read)  --limit 20
// Needs the write_orders (and write_fulfillments) scopes in SHOPIFY_SCOPES. Safe to run again: an order Shopify already matches is skipped.
// The "-C" order of the PARTIAL-PAYMENT flow (see PARTIAL-C-FLOW.md) is never touched: if this app knows #1300-C as a balance order it is skipped.
// REMOVING the "-C" from the order id INSIDE Shiprocket is not done here: Shiprocket's API has no call that renames an order's channel id.
// The list printed at the end is what the team renames in the Shiprocket panel (or re-creates without -C).
import "dotenv/config";
import mongoose from "mongoose";
import { createRequire } from "module";
const require = createRequire(import.meta.url);
const live = process.argv.includes("--live");
const arg = (n, d) => { const i = process.argv.indexOf(n); return i > -1 ? Number(process.argv[i + 1]) || d : d; };
const pages = arg("--pages", 20); const limit = arg("--limit", 0);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await mongoose.connect(process.env.MONGO_URI);
const { DeskOrder } = require("./orders/src/models");
const SR = require("./orders/src/services/shiprocketClient");
const SC = require("./orders/src/services/shopifyClient");
require("./orders/src/services/shopifyAuth"); // registers the stored "Connect Shopify" token, same as the live server (without it the script only tries the client-credentials login, which fails for stores outside the Dev Dashboard organization)
if (!SR.isConfigured()) { console.error("Shiprocket is not set up (SHIPROCKET_EMAIL / SHIPROCKET_PASSWORD)."); process.exit(1); }
if (!SC.isConfigured()) { console.error("Shopify is not set up (SHOPIFY_SHOP / SHOPIFY_CLIENT_ID / SHOPIFY_CLIENT_SECRET)."); process.exit(1); }

const raw = await SR.recentOrders(pages * 100, { fresh: true, pages });
let list = raw.filter((o) => /^#?\d+\s*-\s*C\d{0,2}$/i.test(String(o.channel_order_id || "").trim()));
console.log(`${live ? "LIVE" : "DRY RUN"}: read ${raw.length} Shiprocket orders, ${list.length} carry a -C\n`);
const oi = process.argv.indexOf("--only"); const only = oi > -1 ? String(process.argv[oi + 1] || "").split(",").map((x) => Number(x.trim().replace("#", ""))).filter((n) => Number.isInteger(n) && n > 0) : [];
if (oi > -1 && !only.length) { console.error("--only needs order numbers, e.g.  --only 3771  or  --only 3771,3786"); process.exit(1); }
if (only.length) list = list.filter((o) => only.includes(Number(String(o.channel_order_id || "").match(/\d+/)[0])));
if (limit) list = list.slice(0, limit);

const bucket = (s) => /cancel/i.test(s) ? "cancelled" : /(rto|return)/i.test(s) ? "rto" : /out for pickup/i.test(s) ? "early" : /(deliver|transit|shipped|picked|out for)/i.test(s) ? "shipped" : "early"; // "OUT FOR PICKUP" = the courier has not collected it yet, so Shopify is NOT fulfilled for it
const tally = {}; const rename = [];
for (const o of list) {
  const info = SR.simple(o);
  const name = info.channelOrderId.replace(/^#/, ""); const base = Number(name.match(/^(\d+)/)[1]);
  const kind = bucket(info.status);
  const row = `${name} -> #${base}  Shiprocket: ${info.status || "?"}${info.awb ? ` (AWB ${info.awb})` : ""}`;
  rename.push(`${name} -> ${base}`);
  try {
    const twin = await DeskOrder.findOne({ orderId: { $gte: 10000000 }, replacementOf: base }).select("orderId").lean();
    if (twin) { rename.pop(); console.log(`${row}  | skip: this is the partial-payment balance order of #${base}`); tally.partial_flow = (tally.partial_flow || 0) + 1; continue; }
    const so = await SC.fetchByNumber(base);
    if (!so) { console.log(`${row}  | Shopify has no #${base}`); tally.no_shopify = (tally.no_shopify || 0) + 1; continue; }
    const paid = /^(PAID|PARTIALLY_PAID|PARTIALLY_REFUNDED)$/i.test(String(so.displayFinancialStatus || ""));
    const ful = String(so.displayFulfillmentStatus || "");
    let todo = "none"; let go = null;
    if (kind === "cancelled") { if (so.cancelledAt) todo = "already cancelled"; else if (paid) todo = "MANUAL: paid, refund by hand"; else if (/^FULFILLED$/i.test(ful)) todo = "MANUAL: Shopify order is already fulfilled, check Shiprocket for the real shipment before cancelling"; else { todo = "cancel in Shopify"; go = () => SC.cancelOrder(so.id, { note: `Cancelled in Shiprocket (${name})` }); } }
    else if (kind === "shipped") { if (so.cancelledAt) todo = "MANUAL: Shopify order is cancelled but Shiprocket shipped it"; else if (/^FULFILLED$/i.test(ful)) todo = "already fulfilled"; else { todo = "fulfil in Shopify"; go = () => SC.fulfilOrder(so.id, { number: info.awb, company: info.courier }); } }
    else if (kind === "early" && so.cancelledAt) todo = "MANUAL: Shopify order is cancelled but Shiprocket is still active, cancel it / stop the pickup in Shiprocket";
    else if (kind === "rto") { if ((so.tags || []).includes("shiprocket-rto")) todo = "already tagged"; else { todo = "tag shiprocket-rto"; go = () => SC.setTeamTag(so.id, "shiprocket-rto", []); } }
    console.log(`${row}  | Shopify: ${so.displayFinancialStatus}/${ful || "?"}${so.cancelledAt ? "/cancelled" : ""}  | ${todo}`);
    if (live && go) { await go(); console.log("        done"); await sleep(400); }
    tally[todo] = (tally[todo] || 0) + 1;
  } catch (e) { console.log(`${row}  | FAILED: ${e.message}`); tally.failed = (tally.failed || 0) + 1; }
}
console.log("\nSummary:", tally);
console.log(`\nTo rename in Shiprocket (remove the -C): ${rename.length}\n${rename.join("\n")}`);
{ const fs = require("fs"); fs.writeFileSync("c-rename-list.csv", "shiprocket_name,rename_to\n" + rename.map((r) => r.replace(" -> ", ",")).join("\n") + "\n"); console.log(`(partial-payment orders left out; list saved to c-rename-list.csv)`); }
if (!live) console.log("\nNothing was changed. Run again with --live to update Shopify.");
process.exit(0);
