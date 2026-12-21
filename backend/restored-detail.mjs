import "dotenv/config";
import mongoose from "mongoose";
let conn;
if (process.env.ORDERS_MONGO_URI) { conn = mongoose.createConnection(process.env.ORDERS_MONGO_URI); await conn.asPromise(); }
else { await mongoose.connect(process.env.MONGO_URI); conn = mongoose.connection.useDb(process.env.ORDERS_DB_NAME || "mysoul_orders"); }
const shop = conn.collection("shopifyorders"); const desk = conn.collection("deskorders");
const ids = (await shop.find({ cancelledAt: { $ne: null }, test: { $ne: true } }).project({ orderId: 1 }).toArray()).map((o) => o.orderId);
const rows = await desk.find({ orderId: { $in: ids }, stage: { $in: ["dispatch", "dispatched"] } }).project({ orderId: 1, stage: 1, restoredAt: 1, "dq.step": 1, "dq.awb.awb": 1, "dq.provider.name": 1, "dq.hold.at": 1 }).sort({ orderId: 1 }).toArray();
const by = {};
for (const d of rows) { const k = `${d.stage} | step: ${(d.dq && d.dq.step) || "slip"} | AWB: ${d.dq && d.dq.awb && d.dq.awb.awb ? "yes" : "no"} | ${d.restoredAt ? "restored" : "not restored"}`; (by[k] = by[k] || []).push(d.orderId); }
for (const [k, v] of Object.entries(by).sort()) console.log(`${v.length}\t${k}\t#${v.slice(0, 8).join(", #")}${v.length > 8 ? " ..." : ""}`);
process.exit(0);
