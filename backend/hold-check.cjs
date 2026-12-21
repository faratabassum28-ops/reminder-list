// Checks the Hold queue from the terminal. Default: dry run (changes nothing). Add --apply to really move the orders.
//   node hold-check.cjs            -> dry run, shows what would happen to your 17 orders and everything else on Hold
//   node hold-check.cjs --apply    -> does it
require('dotenv').config();
const mongoose = require('mongoose');
const apply = process.argv.includes('--apply');
// 3826 etc. = the original on Hold (its -C twin shipped); 10003831 = #3831-C itself on Hold
const WATCH = [3708, 3640, 3078, 3068, 3136, 3189, 3095, 3826, 3214, 3262, 3143, 3160, 3142, 2973, 10003831, 3034, 2941];
(async () => {
  await mongoose.connect(process.env.MONGO_URI);
  const OK = require('./orders/src/lib/orderKey');
  const svc = require('./orders/src/services/deskService');
  console.log(apply ? 'APPLYING...' : 'DRY RUN (nothing is changed)...');
  const r = await svc.reconcileHeld({ dryRun: !apply, limit: 500 });
  console.log(`\nChecked ${r.checked} held orders. Would move to In-transit: ${r.handedOver.length}, close as replaced: ${r.replaced.length}, stay on Hold: ${r.left.length}, problems: ${r.failed.length}\n`);
  for (const id of WATCH) {
    const n = OK.displayName(id);
    const h = r.handedOver.find((x) => x.orderId === id);
    const p = r.replaced.find((x) => x.orderId === id);
    const l = r.left.find((x) => x.orderId === id);
    const f = r.failed.filter((x) => x.orderId === id).map((x) => x.error);
    if (h) console.log(`${n}: ${apply ? 'MOVED' : 'WILL MOVE'} to In-transit -> ${h.status} [${h.group}] AWB ${h.awb}`);
    else if (p) console.log(`${n}: ${apply ? 'CLOSED' : 'WILL CLOSE'} as replaced by ${p.twin}`);
    else if (l) console.log(`${n}: STAYS ON HOLD -> saved: ${l.saved} | provider: ${l.provider || '-'} | desk AWB: ${l.deskAwb.join(',') || '-'} | by AWB: ${l.byAwb.join('; ') || '-'} | other: ${l.other || '-'} | twin: ${l.twin || '-'}`);
    else console.log(`${n}: not on Hold (already moved)`);
    if (f.length) console.log(`   errors: ${f.join(' | ')}`);
  }
  const others = r.left.filter((x) => !WATCH.includes(x.orderId));
  if (others.length) console.log(`\nOther orders staying on Hold: ${others.map((x) => x.name).join(', ')}`);
  if (r.failed.length) console.log('\nAll problems:', JSON.stringify(r.failed, null, 1));
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
