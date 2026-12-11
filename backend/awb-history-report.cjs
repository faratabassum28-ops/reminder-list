// READ-ONLY. For every order waiting at Generate label: did it EVER have an AWB, and does one exist in Shiprocket right now?
//   node awb-history-report.cjs     -> prints counts, writes awb-history-report.csv. Changes nothing.
// LIVE_AWB          Shiprocket has an AWB for it now (the 5-minute check moves these on; if any shows here, run: node run-slip-sweep.cjs)
// TWIN_HAS_AWB      its "-C" partial-payment twin (or the original, for a -C order) has an AWB in Shiprocket
// HAD_AWB_CANCELLED an AWB was made for it earlier (see log) but Shiprocket has none now: it must be generated again
// NEVER_HAD_AWB     no AWB at any time: the team generates it
require('dotenv').config();
const fs = require('fs');
const mongoose = require('mongoose');
(async () => {
  await mongoose.connect(process.env.MONGO_URI);
  const { DeskOrder } = require('./orders/src/models');
  const DP = require('./orders/src/lib/dispatch');
  const OK = require('./orders/src/lib/orderKey');
  const rocket = require('./orders/src/services/shiprocketClient');
  const { fmtDate } = require('./orders/src/lib/istTime');
  const docs = (await DeskOrder.find({ stage: 'dispatch', 'dq.step': { $in: ['slip', null] } }).lean()).filter((d) => DP.stepOf(d) === 'slip' && !DP.isHeld(d));
  console.log(`${docs.length} orders at Generate label. Checking Shiprocket, about 1 second each...`);
  const look = async (id) => { try { const r = await rocket.getOrderShipment(id); if (!r.found) return { found: false }; const s = rocket.simple(r.response.order); return { found: true, awb: s.awb || '', status: s.status || '' }; } catch (e) { return { found: false, error: e.message }; } };
  const rows = []; const tally = {};
  for (const d of docs) {
    const hist = new Map(); // awb -> day it was made
    const add = (awb, at) => { if (awb && !hist.has(awb)) hist.set(awb, at ? fmtDate(new Date(at)) : ''); };
    add(d.dq && d.dq.awb && d.dq.awb.awb, d.dq && d.dq.awb && d.dq.awb.at); add(d.dq && d.dq.packed && d.dq.packed.awb, d.dq && d.dq.packed && d.dq.packed.at);
    for (const l of d.log || []) if (['slip_done', 'awb', 'packed', 'moved_back'].includes(l.action)) { const m = String(l.label || '').match(/AWB\s+([A-Za-z0-9\-_/]{5,40})/); if (m) add(m[1].toUpperCase(), l.at); }
    const now = await look(d.orderId);
    let twin = null; const tid = OK.isReplacement(d.orderId) ? OK.baseOf(d.orderId) : d.orderId + OK.C_OFFSET;
    if (!now.awb) twin = await look(tid);
    const cls = now.awb ? 'LIVE_AWB' : twin && twin.awb ? 'TWIN_HAS_AWB' : hist.size ? 'HAD_AWB_CANCELLED' : 'NEVER_HAD_AWB';
    tally[cls] = (tally[cls] || 0) + 1;
    rows.push([d.orderId, OK.displayName(d.orderId), cls, now.awb || '', now.status || (now.found ? '' : 'not found'), twin && twin.awb ? `${OK.displayName(tid)}: ${twin.awb} (${twin.status})` : '', [...hist].map(([a, day]) => `${a}@${day}`).join(' | ')]);
  }
  console.log(tally);
  fs.writeFileSync('awb-history-report.csv', 'orderId,name,class,awb_now,shiprocket_status,twin,awb_history\n' + rows.map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n'));
  console.log('Written: awb-history-report.csv');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
