// Diagnostic: why do the scripts fail to reach Shopify? Prints settings (never secrets) and tries to get a token.  node check-shopify.mjs
import "dotenv/config";
import mongoose from "mongoose";
import { createRequire } from "module";
const require = createRequire(import.meta.url);
const yes = (v) => (v ? "set" : "MISSING");
console.log("--- local .env ---");
console.log("SHOPIFY_SHOP        :", process.env.SHOPIFY_SHOP || "MISSING");
console.log("SHOPIFY_CLIENT_ID   :", yes(process.env.SHOPIFY_CLIENT_ID), process.env.SHOPIFY_CLIENT_ID ? `(${process.env.SHOPIFY_CLIENT_ID.length} chars, starts ${process.env.SHOPIFY_CLIENT_ID.slice(0, 4)}...)` : "");
console.log("SHOPIFY_CLIENT_SECRET:", yes(process.env.SHOPIFY_CLIENT_SECRET), process.env.SHOPIFY_CLIENT_SECRET ? `(${process.env.SHOPIFY_CLIENT_SECRET.length} chars)` : "");
console.log("SHOPIFY_SCOPES      :", process.env.SHOPIFY_SCOPES || "MISSING (default is read-only!)");
console.log("ORDERS_MONGO_URI    :", yes(process.env.ORDERS_MONGO_URI), "| ORDERS_DB_NAME:", process.env.ORDERS_DB_NAME || "(default mysoul_orders)");
console.log("MONGO_URI           :", yes(process.env.MONGO_URI));
await mongoose.connect(process.env.MONGO_URI);
const { Setting } = require("./orders/src/models");
const cfg = require("./orders/src/config");
console.log("\n--- database the script reads ---");
const a = await Setting.findOne({ key: "shopify.auth" }).lean();
const v = a && a.value;
if (!v) console.log("No saved \"Connect Shopify\" token in THIS database. (If Render has one, your local ORDERS_MONGO_URI / ORDERS_DB_NAME differ from Render's.)");
else {
  console.log("Saved token for shop:", v.shop, "| expected:", `${cfg.shopify.shop}.myshopify.com`, v.shop === `${cfg.shopify.shop}.myshopify.com` ? "(match)" : "(MISMATCH: token is ignored)");
  console.log("Saved scope        :", v.scope || "?");
  console.log("Has refresh token  :", !!v.refreshToken, "| expires:", v.expiresAt || "-", "| needsReauth:", !!v.needsReauth);
}
console.log("\n--- try to get a token the way the scripts do ---");
require("./orders/src/services/shopifyAuth");
const SC = require("./orders/src/services/shopifyClient");
try { await SC.getToken(); console.log("OK. Token scopes:", SC.scopes().join(",") || "(not reported)"); }
catch (e) { console.log("FAILED:", e.message); }
process.exit(0);
