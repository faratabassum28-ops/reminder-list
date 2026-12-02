// Scan (and optionally fix) fixed-EMI enrolments whose unpaid EMIs are uneven. Shared by the Admin page route.
// Fully-paid EMIs, due dates and each student's total are never changed; see E.planEqualise.
const { Program, Batch, Student, Enrollment, Instalment } = require('../models');
const money = require('./money');
const E = require('../lib/emi');

const OURS = /^(Standardised|Evened out)/;
const REASON = 'Evened out the unpaid EMIs (the imported sheet had uneven amounts)';

async function run(user, { apply = false, includeCustom = false } = {}) {
  const rows = [];
  const tally = { ok: 0, fix: 0, manual: 0, custom: 0, failed: 0 };
  for (const program of await Program.find({}).lean()) {
    const fixed = E.fixedEmiCount(program);
    if (!fixed) continue;
    for (const batch of await Batch.find({ program: program._id }).lean()) {
      for (const enr of await Enrollment.find({ batch: batch._id }).lean()) {
        if (['Dropped', 'Refunded'].includes(enr.manual_status)) continue;
        const student = await Student.findById(enr.student).lean();
        const base = { enrollment: String(enr._id), program: program.code, batch: batch.batch_name, student: student ? student.full_name : '?' };
        const insts = await Instalment.find({ enrollment: enr._id, type: 'EMI' }).lean();
        const plan = E.planEqualise(insts.map((i) => ({ ...i, id: String(i._id) })), fixed);
        if (plan.status === 'ok') { tally.ok++; continue; }
        if (plan.status === 'manual') { tally.manual++; rows.push({ ...base, result: 'manual', detail: plan.reason }); continue; }
        const changes = plan.changes.map((c) => ({ emi_number: c.emi_number, from: c.from, to: c.to }));
        const hand = (enr.plan_history || []).some((h) => !OURS.test(h.reason || ''));
        if (hand && !includeCustom) { tally.custom++; rows.push({ ...base, result: 'skipped', detail: 'An admin restructured this plan by hand', changes }); continue; }
        if (!apply) { tally.fix++; rows.push({ ...base, result: 'would_fix', changes }); continue; }
        try {
          await money.equaliseUnpaid(user, enr._id, plan.changes, REASON);
          tally.fix++; rows.push({ ...base, result: 'fixed', changes });
        } catch (e) { tally.failed++; rows.push({ ...base, result: 'failed', detail: e.message, changes }); }
      }
    }
  }
  return { applied: apply, tally, rows };
}
module.exports = { run };
