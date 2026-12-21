// Orders cancelled in Shopify but NOT cancelled on the dashboard (desk).
//   node cancel-mismatch.mjs          -> report only (changes nothing)
//   node cancel-mismatch.mjs --fix    -> marks the "safe" group as Cancelled on the dashboard (same as the desk's own sync does)
import "dotenv/config";
import mongoose from "mongoose";
let conn;
if (process.env.ORDERS_MONGO_URI) { conn = mongoose.createConnection(process.env.ORDERS_MONGO_URI); await conn.asPromise(); }
else { await mongoose.connect(process.env.MONGO_URI); conn = mongoose.connection.useDb(process.env.ORDERS_DB_NAME || "mysoul_orders"); }
const fix = process.argv.includes("--fix");
const shop = conn.collection("shopifyorders"); const desk = conn.collection("deskorders");
const cancelled = await shop.find({ cancelledAt: { $ne: null }, test: { $ne: true } }).project({ orderId: 1, name: 1, cancelledAt: 1, financialStatus: 1, total: 1 }).toArray();
const byId = new Map((await desk.find({ orderId: { $in: cancelled.map((o) => o.orderId) } }).project({ orderId: 1, stage: 1, restoredAt: 1, refund: 1 }).toArray()).map((d) => [d.orderId, d]));
const groups = { safe: [], dispatched: [], refundq: [], restored: [], notInDesk: [] };
for (const o of cancelled) {
  const d = byId.get(o.orderId);
  if (!d) { groups.notInDesk.push([o, null]); continue; }
  if (d.stage === "cancelled") continue;
  if (d.stage === "dispatched") groups.dispatched.push([o, d]);
  else if (d.stage === "refundq") groups.refundq.push([o, d]);
  else if (d.restoredAt) groups.restored.push([o, d]);
  else groups.safe.push([o, d]);
}
const show = (title, hint, rows) => {
  console.log(`\n== ${title}: ${rows.length}  (${hint})`);
  for (const [o, d] of rows.slice(0, 200)) console.log(`  ${o.name || "#" + o.orderId}\tdesk: ${d ? d.stage : "-"}\tshopify cancelled ${new Date(o.cancelledAt).toISOString().slice(0, 10)}\t${o.financialStatus || ""}\t${o.total ?? ""}`);
};
console.log(`Shopify orders cancelled: ${cancelled.length}`);
show("SAFE TO FIX", "still open on the dashboard; --fix cancels them there", groups.safe);
show("DISPATCHED", "already shipped on the dashboard: check the parcel in Shiprocket/Shipway by hand, not auto-fixed", groups.dispatched);
show("IN REFUND QUEUE", "expected: they close after Step 2", groups.refundq);
show("RESTORED ON PURPOSE", "an admin restored these: left alone", groups.restored);
show("NOT IN DESK", "older than the desk start date or never imported: ignore", groups.notInDesk);
if (fix && groups.safe.length) {
  const now = new Date(); let n = 0;
  for (const [o, d] of groups.safe) {
    const r = await desk.updateOne({ orderId: o.orderId, stage: d.stage }, {
      $set: { stage: "cancelled", dueAt: null, cancel: { reason: "Cancelled in Shopify", note: "", at: new Date(o.cancelledAt), byName: "Shopify", auto: true, fromStage: d.stage } },
      $push: { log: { at: now, by: "Shopify", action: "shopify_cancel", stage: d.stage, fu: "", label: "Order was cancelled in Shopify (cancel-mismatch fix)" } }, $inc: { rev: 1 } });
    n += r.modifiedCount || 0;
  }
  console.log(`\nFixed ${n} orders on the dashboard.`);
} else if (groups.safe.length) console.log("\nRun again with --fix to cancel the SAFE group on the dashboard.");
process.exit(0);
