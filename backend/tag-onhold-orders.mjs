// One-time: add the "team_onhold" tag in Shopify to every order that is ON HOLD right now in the Dispatch queue.
// (New holds are tagged automatically by the website; this is only for orders held before that change.)
//   node tag-onhold-orders.mjs              -> DRY RUN: lists the held orders. Changes nothing.
//   node tag-onhold-orders.mjs --live       -> adds the tag in Shopify.   Optional: --only 3427,3446
import "dotenv/config";
import mongoose from "mongoose";
import { createRequire } from "module";
const require = createRequire(import.meta.url);
const live = process.argv.includes("--live");
const oi = process.argv.indexOf("--only");
const only = oi > -1 ? String(process.argv[oi + 1] || "").split(",").map((x) => Number(x.trim().replace("#", ""))).filter((n) => Number.isInteger(n) && n > 0) : [];

const TAG = "team_onhold";
const OTHERS = ["team-confirmed", "team-cancelled", "team-partial-pay"]; // same rule as the website: one team tag at a time

await mongoose.connect(process.env.MONGO_URI);
require("./orders/src/services/shopifyAuth"); // registers the stored "Connect Shopify" token, same as the live server
const SC = require("./orders/src/services/shopifyClient");
const cfg = require("./orders/src/config");
const { DeskOrder, ShopifyOrder } = require("./orders/src/models");

if (live && (!SC.isConfigured() || !/(^|,)write_orders(,|$)/.test(cfg.shopify.scopes))) {
  console.error("Shopify is not set up to write tags: SHOPIFY_SCOPES must include write_orders. Nothing was changed.");
  process.exit(1);
}

const q = { stage: "dispatch", "dq.hold.at": { $ne: null } };
if (only.length) q.orderId = { $in: only };
const held = await DeskOrder.find(q).select("orderId dq.hold").sort({ orderId: 1 }).lean();
console.log(`${live ? "LIVE" : "DRY RUN"}: ${held.length} order(s) on hold\n`);

const tally = { tagged: 0, already: 0, noShopifyId: 0, failed: 0 };
for (const d of held) {
  const so = await ShopifyOrder.findOne({ orderId: d.orderId }).select("shopifyId tags").lean();
  const name = `#${d.orderId}`;
  if (!so || !so.shopifyId) { tally.noShopifyId++; console.log(`${name}: skipped, no Shopify id (a "-C" order the website made has no Shopify order)`); continue; }
  if ((so.tags || []).includes(TAG)) { tally.already++; console.log(`${name}: already has ${TAG}`); continue; }
  if (!live) { tally.tagged++; console.log(`${name}: would add ${TAG}`); continue; }
  try {
    await SC.setTeamTag(so.shopifyId, TAG, OTHERS);
    await ShopifyOrder.updateOne({ orderId: d.orderId }, { $addToSet: { tags: TAG } });
    await ShopifyOrder.updateOne({ orderId: d.orderId }, { $pull: { tags: { $in: OTHERS } } });
    await DeskOrder.updateOne({ orderId: d.orderId }, { $push: { log: { at: new Date(), by: "System", action: "shopify_tag", stage: "", fu: "", label: `Tag “${TAG}” added in Shopify` } } });
    tally.tagged++; console.log(`${name}: tagged`);
  } catch (e) {
    tally.failed++; console.log(`${name}: FAILED, ${e.message}`);
    await DeskOrder.updateOne({ orderId: d.orderId }, { $push: { log: { at: new Date(), by: "System", action: "shopify_tag_failed", stage: "", fu: "", label: `Tag “${TAG}” NOT added in Shopify: ${e.message}` } } }).catch(() => {});
  }
  await new Promise((r) => setTimeout(r, 600)); // stay under Shopify's rate limit
}
console.log("\nSummary:", tally);
if (!live) console.log("Nothing was changed. Run again with --live to apply.");
process.exit(0);
