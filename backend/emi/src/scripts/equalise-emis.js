// One-off fix: even out EMIs that are not fully paid yet, so no EMI carries a stray extra amount
// (e.g. EMI 4 = 17,714 while EMIs 5-10 = 15,131, because the original sheet had uneven amounts).
//
//   cd backend
//   node emi/src/scripts/equalise-emis.js                  # DRY RUN: prints + writes emi-equalise-report.csv, changes nothing
//   node emi/src/scripts/equalise-emis.js --apply          # does it (old amounts kept in plan history + activity log)
//   node emi/src/scripts/equalise-emis.js --include-custom # ALSO touch plans someone restructured by hand with their own reason
//
// Fully-paid EMIs, due dates and each student's total are never changed. Only fixed-EMI programs (SUPER = 10) are looked at.
// Anything it cannot do safely is listed as MANUAL and left alone.
require('dotenv').config({ path: require('path').join(__dirname, '..', '..', '..', '.env') });
const fs = require('fs');
const mongoose = require('mongoose');
const { User, Program, Batch, Student, Enrollment, Instalment } = require('../models');
const money = require('../services/money');
const E = require('../lib/emi');

const APPLY = process.argv.includes('--apply');
const INCLUDE_CUSTOM = process.argv.includes('--include-custom');
const OURS = /^(Standardised|Evened out)/;

async function main() {
  await mongoose.connect(process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/reminder_list');
  await require('../db').emi().asPromise();
  const admin = await User.findOne({ role: 'Admin', active: { $ne: false } });
  if (APPLY && !admin) throw new Error('No active EMI admin found to record the change under');

  const rows = [['program', 'batch', 'student', 'phone', 'result', 'detail']];
  const tally = { ok: 0, fix: 0, manual: 0, custom: 0, failed: 0 };

  for (const program of await Program.find({}).lean()) {
    const fixed = E.fixedEmiCount(program);
    if (!fixed) continue;
    for (const batch of await Batch.find({ program: program._id }).lean()) {
      for (const enr of await Enrollment.find({ batch: batch._id }).lean()) {
        if (['Dropped', 'Refunded'].includes(enr.manual_status)) continue;
        const student = await Student.findById(enr.student).lean();
        const base = [program.code, batch.batch_name, student ? student.full_name : '?', student ? student.phone : ''];
        const insts = await Instalment.find({ enrollment: enr._id, type: 'EMI' }).lean();
        const plan = E.planEqualise(insts.map((i) => ({ ...i, id: String(i._id) })), fixed);
        if (plan.status === 'ok') { tally.ok++; continue; }
        if (plan.status === 'manual') { tally.manual++; rows.push([...base, 'MANUAL', plan.reason]); continue; }
        const hand = (enr.plan_history || []).some((h) => !OURS.test(h.reason || ''));
        if (hand && !INCLUDE_CUSTOM) { tally.custom++; rows.push([...base, 'SKIPPED (restructured by hand)', plan.changes.map((c) => `EMI ${c.emi_number}: ${c.from}->${c.to}`).join(' | ')]); continue; }
        const detail = plan.changes.map((c) => `EMI ${c.emi_number}: ${c.from}->${c.to}`).join(' | ');
        if (!APPLY) { tally.fix++; rows.push([...base, 'WOULD FIX', detail]); continue; }
        try {
          await money.equaliseUnpaid(admin, enr._id, plan.changes, 'Evened out the unpaid EMIs (the imported sheet had uneven amounts)');
          tally.fix++; rows.push([...base, 'FIXED', detail]);
        } catch (e) { tally.failed++; rows.push([...base, 'FAILED', e.message]); }
      }
    }
  }

  const csv = rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n');
  fs.writeFileSync('emi-equalise-report.csv', csv + '\n');
  console.log(APPLY ? 'APPLIED' : 'DRY RUN (nothing changed; re-run with --apply)');
  console.log(`already even: ${tally.ok} | ${APPLY ? 'fixed' : 'to fix'}: ${tally.fix} | skipped (hand-restructured): ${tally.custom} | manual review: ${tally.manual} | failed: ${tally.failed}`);
  console.log('Report written to emi-equalise-report.csv');
  await require('../db').emi().close();
  await mongoose.disconnect();
}
main().catch((e) => { console.error(e); process.exit(1); });
