import "dotenv/config";
import mongoose from "mongoose";
let conn;
if (process.env.ORDERS_MONGO_URI) {
  conn = mongoose.createConnection(process.env.ORDERS_MONGO_URI);
  await conn.asPromise();
} else {
  await mongoose.connect(process.env.MONGO_URI);
  conn = mongoose.connection.useDb(process.env.ORDERS_DB_NAME || "mysoul_orders");
}
console.log("using ORDERS_MONGO_URI:", !!process.env.ORDERS_MONGO_URI, "| db:", conn.name, "@", conn.host);
const c = conn.collection("deskorders");
console.log("orders:", await c.countDocuments());
console.log("cancelled:", await c.countDocuments({ stage: "cancelled" }));
console.log("cancelled last 7 days:", await c.countDocuments({ stage: "cancelled", "cancel.at": { $gte: new Date(Date.now() - 7 * 864e5) } }));
process.exit(0);
