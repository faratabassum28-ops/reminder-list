require('dotenv').config();
const mongoose = require('mongoose');
(async () => {
  await mongoose.connect(process.env.MONGO_URI);
  const { DeskOrder, ShipwayShipment } = require('./orders/src/models');
  const DP = require('./orders/src/lib/dispatch');
  const docs = (await DeskOrder.find({ stage: 'dispatch', 'dq.step': { $in: ['slip', null] } }).lean()).filter((d) => DP.stepOf(d) === 'slip' && !DP.isHeld(d));
  const ships = await ShipwayShipment.find({ orderId: { $in: docs.map((d) => d.orderId) } }).lean();
  const m = new Map(ships.map((s) => [s.orderId, s]));
  const rows = docs.filter((d) => !(d.log || []).some((l) => l.action === 'moved_back')).map((d) => { const s = m.get(d.orderId) || {}; return { order: d.orderId, provider: (d.dq && d.dq.provider && d.dq.provider.name) || '-', found: s.found, awb: s.awb || '', status: s.status || '', checked: s.checkedAt ? new Date(s.checkedAt).toISOString().slice(11, 16) : '', error: (s.error || '').slice(0, 60) }; });
  console.table(rows);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
