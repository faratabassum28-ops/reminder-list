// READ-ONLY: is each order really cancelled in Shopify?  Compares the app's status with Shopify's.
//   node shopify-status-check.mjs                 checks every order the low-RTO-risk sweep restored (about 97)
//   node shopify-status-check.mjs 3122 3133 ...   checks only these
// Prints one line per order that does NOT match (cancelled in the app but open in Shopify), plus a summary.
import "dotenv/config";
import mongoose from "mongoose";
import { createRequire } from "module";
const require = createRequire(import.meta.url);
const nums = process.argv.slice(2).map((x) => Number(String(x).replace("#", ""))).filter((n) => Number.isInteger(n) && n > 0);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await mongoose.connect(process.env.MONGO_URI);
const { DeskOrder } = require("./orders/src/models");
const SC = require("./orders/src/services/shopifyClient");
require("./orders/src/services/shopifyAuth");
if (!SC.isConfigured()) { console.error("Shopify is not set up (SHOPIFY_SHOP / SHOPIFY_CLIENT_ID / SHOPIFY_CLIENT_SECRET)."); process.exit(1); }
const q = nums.length ? { orderId: { $in: nums } } : { log: { $elemMatch: { action: "restore", label: /low RTO risk/i } } };
const docs = (await DeskOrder.find(q).select("orderId stage").lean()).sort((a, b) => a.orderId - b.orderId);
console.log(`Checking ${docs.length} order(s) in Shopify...\n`);
const tally = {};
for (const d of docs) {
  let so = null; let err = "";
  try { so = await SC.fetchByNumber(d.orderId); } catch (e) { err = e.message; }
  const fin = so ? String(so.displayFinancialStatus || "") : ""; const ful = so ? String(so.displayFulfillmentStatus || "") : "";
  const shopCancelled = !!(so && so.cancelledAt);
  const key = err ? "check failed" : !so ? "not in Shopify" : `app: ${d.stage} | Shopify: ${shopCancelled ? "cancelled" : "OPEN"}`;
  tally[key] = (tally[key] || 0) + 1;
  if (err) console.log(`#${d.orderId}  check failed: ${err.slice(0, 100)}`);
  else if (d.stage === "cancelled" && so && !shopCancelled) console.log(`#${d.orderId}  cancelled in the app but OPEN in Shopify  (${fin}/${ful})${/^(PAID|PARTIALLY_PAID)$/i.test(fin) ? "  <- paid: cancel by hand with a refund" : ""}`);
  await sleep(350);
}
console.log("\nSummary:", tally);
process.exit(0);
