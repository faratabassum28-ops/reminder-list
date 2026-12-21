import "dotenv/config";
import mongoose from "mongoose";
let conn;
if (process.env.ORDERS_MONGO_URI) { conn = mongoose.createConnection(process.env.ORDERS_MONGO_URI); await conn.asPromise(); }
else { await mongoose.connect(process.env.MONGO_URI); conn = mongoose.connection.useDb(process.env.ORDERS_DB_NAME || "mysoul_orders"); }
const apply = process.argv.includes("--apply");
const shop = conn.collection("shopifyorders"); const desk = conn.collection("deskorders");
const cancelled = await shop.find({ cancelledAt: { $ne: null }, test: { $ne: true } }).project({ orderId: 1, cancelledAt: 1 }).toArray();
const at = new Map(cancelled.map((o) => [o.orderId, o.cancelledAt]));
const rows = await desk.find({ orderId: { $in: [...at.keys()] }, stage: "dispatch" }).project({ orderId: 1, rev: 1, restoredAt: 1, "dq.step": 1, "dq.awb.awb": 1 }).sort({ orderId: 1 }).toArray();
console.log(`Orders in the Dispatch queue that are cancelled in Shopify: ${rows.length}`);
const risky = rows.filter((d) => d.dq && (d.dq.step === "packed" || d.dq.step === "handover" || (d.dq.awb && d.dq.awb.awb)));
if (risky.length) console.log(`WARNING: ${risky.length} already have an AWB or are packed/handed over: #${risky.map((d) => d.orderId).join(", #")}`);
if (!apply) { console.log(rows.map((d) => "#" + d.orderId).join(" ")); console.log("\nDry run: nothing changed. Add --apply to move them to Cancelled."); process.exit(0); }
const now = new Date(); let n = 0;
for (const d of rows) {
  const r = await desk.updateOne({ orderId: d.orderId, stage: "dispatch", rev: d.rev || 0 }, {
    $set: { stage: "cancelled", dueAt: null, cancel: { reason: "Cancelled in Shopify", note: "Removed from the Dispatch queue: already cancelled in Shopify", at: new Date(at.get(d.orderId)), byName: "Shopify", auto: true, fromStage: "dispatch" } },
    $push: { log: { at: now, by: "Shopify", action: "shopify_cancel", stage: "dispatch", fu: "", label: "Order is cancelled in Shopify: moved from the Dispatch queue to Cancelled" } },
    $inc: { rev: 1 } });
  n += r.modifiedCount || 0;
}
console.log(`Moved ${n} of ${rows.length} orders to Cancelled.`);
process.exit(0);
