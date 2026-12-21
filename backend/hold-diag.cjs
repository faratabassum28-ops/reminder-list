require('dotenv').config();
const mongoose = require('mongoose');
(async () => {
  await mongoose.connect(process.env.MONGO_URI);
  const { DeskOrder, ShipwayShipment, ShopifyOrder } = require('./orders/src/models');
  console.log('DB:', DeskOrder.db.name, '| saved shipments in total:', await ShipwayShipment.countDocuments(), '| found:', await ShipwayShipment.countDocuments({ found: true }));
  const held = await DeskOrder.find({ stage: 'dispatch', 'dq.hold.at': { $ne: null } }).select('orderId dq.step dq.provider.name dq.awb.awb replacement.orderId replacementOf').lean();
  for (const d of held) {
    const s = await ShipwayShipment.findOne({ orderId: d.orderId }).select('found provider group status awb checkedAt error').lean();
    const so = await ShopifyOrder.findOne({ orderId: d.orderId }).select('name').lean();
    console.log((so && so.name) || d.orderId, '| id', d.orderId, '| step', d.dq && d.dq.step, '| prov', d.dq && d.dq.provider && d.dq.provider.name, '| deskAWB', d.dq && d.dq.awb && d.dq.awb.awb, '| twin', (d.replacement && d.replacement.orderId) || d.replacementOf || '-', '| SHIP', s ? JSON.stringify(s) : 'none');
  }
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
