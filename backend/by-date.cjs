require('dotenv').config();
const fs = require('fs');
const mongoose = require('mongoose');
(async () => {
  await mongoose.connect(process.env.MONGO_URI);
  const { DeskOrder } = require('./orders/src/models');
  const { fmtDate } = require('./orders/src/lib/istTime');
  const docs = await DeskOrder.find({ 'log.label': /today's AWB/ }).select('orderId stage dq.step log').lean();
  const rows = []; const tally = {};
  for (const d of docs) {
    const mb = [...d.log].reverse().find((l) => l.action === 'moved_back' && /today's AWB/.test(l.label || ''));
    if (!mb) continue;
    const awb = ((mb.label || '').match(/AWB (\S+) cancelled/) || [])[1] || '';
    const sd = [...d.log].reverse().find((l) => l.action === 'slip_done' && (l.label || '').includes(awb));
    const madeOn = sd ? fmtDate(new Date(sd.at)) : 'unknown';
    tally[madeOn] = (tally[madeOn] || 0) + 1;
    rows.push([d.orderId, awb, madeOn, sd ? new Date(sd.at).toISOString() : '', sd ? sd.by : '', d.stage, (d.dq && d.dq.step) || '']);
  }
  console.log('AWB label made on:', tally);
  fs.writeFileSync('cancelled-by-date.csv', 'orderId,awb,madeOn,madeAt,by,stage,step\n' + rows.map((r) => r.join(',')).join('\n'));
  console.log('Written: cancelled-by-date.csv');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
