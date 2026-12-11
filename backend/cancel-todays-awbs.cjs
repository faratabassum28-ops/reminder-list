// Cancel every AWB created TODAY (IST) and send those orders back to "Generate label" in the Dispatch queue.
//
//   node cancel-todays-awbs.js                 -> DRY RUN: lists what it would do, changes nothing, writes cancel-awbs-<date>.csv
//   node cancel-todays-awbs.js --apply         -> cancels the AWBs at Shiprocket, then resets those orders here
//   node cancel-todays-awbs.js --apply --limit 1  -> TEST on one order first, then check the Shiprocket wallet for the refund
//   node cancel-todays-awbs.js --apply --db-only  -> only resets orders here (you cancel AWBs at the courier panels yourself)
//
// Shipway: this codebase has NO call that cancels an AWB at Shipway (cancelOrder is refused once a label exists). Shipway orders are
// reset here and listed in the CSV so the AWBs can be cancelled in the Shipway panel. Do that BEFORE the team presses DONE again.
require('dotenv').config();
const fs = require('fs');
const mongoose = require('mongoose');

const APPLY = process.argv.includes('--apply');
const DB_ONLY = process.argv.includes('--db-only');
const li = process.argv.indexOf('--limit');
const LIMIT = li > -1 ? Number(process.argv[li + 1]) || 0 : 0; // --limit 1 = test on one order

(async () => {
  await mongoose.connect(process.env.MONGO_URI);
  const { DeskOrder } = require('./orders/src/models');
  const DP = require('./orders/src/lib/dispatch');
  const PR = require('./orders/src/lib/providers');
  const { startOfDay, fmtDate } = require('./orders/src/lib/istTime');
  const SR = require('./orders/src/services/shiprocketClient');

  const dayStart = startOfDay(new Date());
  console.log(`Today (IST): ${fmtDate(dayStart)}  | mode: ${APPLY ? (DB_ONLY ? 'APPLY (db only)' : 'APPLY') : 'DRY RUN'}`);

  // Orders still in the queue whose AWB was created today. dq.awb.at is when the AWB was saved (slip step); dq.slip.at is the fallback.
  const docs = await DeskOrder.find({
    stage: 'dispatch', 'dq.step': { $in: ['manifest', 'packed', 'handover'] },
    $or: [{ 'dq.awb.at': { $gte: dayStart } }, { 'dq.awb.awb': { $in: [null, ''] }, 'dq.slip.at': { $gte: dayStart } }],
  }).lean();

  const rows = docs.map((d) => ({ d, orderId: d.orderId, step: d.dq.step, provider: PR.providerOf(d), ...DP.awbOf(d), manifest: DP.manifestOf(d), held: DP.isHeld(d) }));
  const noAwb = rows.filter((r) => !r.awb);
  const work = rows.filter((r) => r.awb).slice(0, LIMIT || undefined);
  const count = (k) => work.reduce((m, r) => ((m[r[k]] = (m[r[k]] || 0) + 1), m), {});
  console.log(`Found ${work.length} orders with an AWB created today.  By step:`, count('step'), ' By provider:', count('provider'));
  if (noAwb.length) console.log(`Skipped ${noAwb.length} with no AWB on record:`, noAwb.map((r) => r.orderId).join(', '));
  const dispatched = await DeskOrder.countDocuments({ stage: 'dispatched', 'dispatch.at': { $gte: dayStart } });
  if (dispatched) console.log(`NOTE: ${dispatched} orders were already handed over today (In-transit). They are NOT touched: cancel those by hand if needed.`);

  const out = [['orderId', 'provider', 'step', 'awb', 'courier', 'manifest', 'provider_cancel', 'db_reset', 'note']];
  const results = new Map();

  if (APPLY && !DB_ONLY) {
    const sr = work.filter((r) => r.provider === 'shiprocket');
    for (let i = 0; i < sr.length; i += 20) { // small batches: one bad AWB should not hide the rest
      const batch = sr.slice(i, i + 20);
      try {
        const res = await SR.cancelAwbs(batch.map((r) => r.awb));
        batch.forEach((r) => results.set(r.orderId, res));
        console.log(`Shiprocket batch ${i / 20 + 1}: ${res.cancelled ? 'cancelled' : 'FAILED'} - ${res.message}`);
      } catch (e) { batch.forEach((r) => results.set(r.orderId, { cancelled: false, message: e.message })); console.log(`Shiprocket batch ${i / 20 + 1}: ERROR ${e.message}`); }
    }
  }

  const now = new Date();
  const who = { id: 'system', name: 'AWB reset script' };
  let reset = 0; let kept = 0;
  for (const r of work) {
    let providerCancel = r.provider === 'shipway' ? 'MANUAL (Shipway panel)' : (APPLY && !DB_ONLY ? '' : 'pending');
    let dbReset = 'pending'; let note = '';
    if (APPLY) {
      const pr = results.get(r.orderId);
      if (r.provider === 'shiprocket' && !DB_ONLY) providerCancel = pr && pr.cancelled ? 'cancelled' : `FAILED: ${pr ? pr.message : 'not sent'}`;
      // Never reset an order whose Shiprocket AWB is still live: the team would book a second shipment.
      if (r.provider === 'shiprocket' && !DB_ONLY && !(pr && pr.cancelled)) { dbReset = 'NOT reset'; note = 'AWB still live at Shiprocket'; kept++; }
      else {
        try {
          const t = DP.movedBack(r.d, 'slip', `today's AWB ${r.awb} cancelled, label to be generated again`, who, now);
          t.set.dq.packed = null; t.set.dq.slip = null; t.set.dq.hold = t.set.dq.hold || null;
          const upd = await DeskOrder.findOneAndUpdate(
            { orderId: r.orderId, rev: r.d.rev || 0, stage: 'dispatch' },
            { $set: { dq: t.set.dq }, $push: { log: { $each: t.entries } }, $inc: { rev: 1 } }, { new: true });
          dbReset = upd ? 'reset' : 'SKIPPED (changed meanwhile)'; if (upd) reset++; else kept++;
        } catch (e) { dbReset = 'ERROR'; note = e.message; kept++; }
      }
    }
    out.push([r.orderId, r.provider, r.step, r.awb, r.courier, r.manifest, providerCancel, dbReset, note]);
  }

  const file = `cancel-awbs-${fmtDate(dayStart)}${APPLY ? '' : '-dryrun'}.csv`;
  fs.writeFileSync(file, out.map((l) => l.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\n'));
  console.log(APPLY ? `Done. Reset ${reset} orders to Generate label, ${kept} left as they were.` : 'Dry run only. Nothing changed. Re-run with --apply to do it.');
  console.log(`Report: ${file}`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
