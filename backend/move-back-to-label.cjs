// Move the orders whose "Generate label" step was marked done TODAY (India time) back to "Generate label".
//   node move-back-to-label.cjs                      DRY RUN: lists the orders, changes nothing
//   node move-back-to-label.cjs --apply              does it (saves move-back-backup-<time>.json first)
//   node move-back-to-label.cjs --apply --include-handover   also orders already handed over to the courier (normally NOT wanted)
//   node move-back-to-label.cjs --restore move-back-backup-<time>.json   puts the orders back exactly as they were
// Moving back clears the AWB saved on the card; pressing "Generate label done" again fetches the AWB the service already holds (no new AWB is booked).
require('dotenv').config();
const fs = require('fs');
const mongoose = require('mongoose');
const has = (f) => process.argv.includes(f); const val = (f) => { const i = process.argv.indexOf(f); return i > -1 ? process.argv[i + 1] : ''; };
(async () => {
  await mongoose.connect(process.env.MONGO_URI);
  const { DeskOrder } = require('./orders/src/models'); const MB = require('./orders/src/lib/moveBack');
  if (has('--restore')) {
    const rows = JSON.parse(fs.readFileSync(val('--restore'), 'utf8')); let n = 0;
    for (const r of rows) { const u = await DeskOrder.updateOne({ orderId: r.orderId }, { $set: { dq: r.before }, $push: { log: { at: new Date(), by: 'Admin script', action: 'restored', stage: 'dispatch', label: 'Put back where it was before the bulk move to Generate label' } }, $inc: { rev: 1 } }); n += u.modifiedCount; }
    console.log(`Restored ${n} of ${rows.length} orders.`); return process.exit(0);
  }
  const now = new Date(), includeHandover = has('--include-handover');
  const docs = await DeskOrder.find(MB.queryFor(now, { includeHandover })).lean();
  const plans = docs.map((d) => MB.planOne(d, { now }));
  const by = {}; for (const p of plans) by[p.from] = (by[p.from] || 0) + 1;
  console.log(`Generate label was done today (since ${MB.todayStartIST(now).toISOString()}) on ${plans.length} orders still in the Dispatch queue:`, by);
  for (const p of plans) console.log(`  #${p.orderId}  now at ${p.from}  AWB ${p.awb || '-'}`);
  const done = await DeskOrder.countDocuments({ stage: 'dispatch', 'dq.step': 'handover', 'dq.slip.at': { $gte: MB.todayStartIST(now) } });
  if (!includeHandover && done) console.log(`\n${done} more were already HANDED OVER today and are left alone (add --include-handover to move those too).`);
  if (!has('--apply')) { console.log('\nDRY RUN - nothing changed. Run again with --apply to move them.'); return process.exit(0); }
  const file = `move-back-backup-${now.toISOString().replace(/[:.]/g, '-')}.json`;
  fs.writeFileSync(file, JSON.stringify(plans.map((p) => ({ orderId: p.orderId, before: p.before })), null, 1)); console.log(`\nBackup saved: ${file}`);
  let ok = 0; const skipped = [];
  for (const p of plans) {
    const d = docs.find((x) => x.orderId === p.orderId);
    const u = await DeskOrder.findOneAndUpdate({ orderId: p.orderId, rev: d.rev || 0 }, { $set: p.set, $push: { log: { $each: p.entries } }, $inc: { rev: 1 } }, { new: true }).lean();
    if (u) ok++; else skipped.push(p.orderId); // someone changed it while we ran: left as it is
  }
  console.log(`Moved back to Generate label: ${ok} of ${plans.length}.${skipped.length ? ' Changed by someone meanwhile, NOT moved: ' + skipped.join(', ') : ''}`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
