require('dotenv').config();
const mongoose = require('mongoose');
(async () => {
  await mongoose.connect(process.env.MONGO_URI);
  const id = Number(process.argv[2]);
  const rocket = require('./orders/src/services/shiprocketClient');
  const { ShipwayShipment, DeskOrder } = require('./orders/src/models');
  const r = await rocket.getOrderShipment(id);
  console.log('Shiprocket:', r.found ? JSON.stringify(rocket.simple(r.response.order)) : r.message);
  console.log('Saved shipment:', JSON.stringify(await ShipwayShipment.findOne({ orderId: id }).select('found awb status provider checkedAt error').lean()));
  const d = await DeskOrder.findOne({ orderId: id }).select('stage dq.step dq.provider dq.awb').lean();
  console.log('Desk order:', JSON.stringify(d));
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
