// Pure business logic. No database access here, so every rule in the spec
// (sections 2, 6, 8, 9) can be unit-tested on its own.
const { diffDays, addMonths, isValidDate } = require('./dates');

const DEFAULT_RULES = { days_before: 3, grace_days: 2, defaulter_days: 30 };
const MANUAL_STATUSES = ['Paused', 'Refunded', 'Dropped'];

/* ---------- Fixed EMI count ----------
   The PMS gives every SUPER student the same 10-EMI plan (EMI 1..10, after the upfront EMI 0).
   A program can pin this with `fixed_emis`; SUPER is pinned here too, so it holds even before the setting is saved. */
const FIXED_EMIS_BY_PROGRAM = { SUPER: 10 };
function fixedEmiCount(program) {
  if (!program) return null;
  if (Number.isInteger(program.fixed_emis) && program.fixed_emis > 0) return program.fixed_emis;
  return FIXED_EMIS_BY_PROGRAM[String(program.code || '').toUpperCase()] || null;
}

/* The most EMIs a program may have. A fixed-EMI program is capped at exactly its fixed count, so an old, lower `max_emis`
   (e.g. SUPER saved with 6/7/8) can never block the 10-EMI plan. */
function maxEmiCount(program) {
  const fixed = fixedEmiCount(program);
  if (fixed) return fixed;
  return (program && program.max_emis) || 12;
}

const isInt = (n) => Number.isInteger(n);
const sum = (arr, f = (x) => x) => arr.reduce((a, x) => a + (f(x) || 0), 0);

/* ---------- Fee maths (spec section 6) ---------- */
function computeFees({ total_fee = 0, adjustments = [], discount = 0, application_fee = 0, commitment_fee = 0 }) {
  const total_adjustment = sum(adjustments, (a) => a.amount);
  const net_payable = total_fee - total_adjustment - discount;
  const balance_due = net_payable - application_fee - commitment_fee;
  return { total_adjustment, net_payable, balance_due };
}

/* ---------- Auto-split (step 3): equal split, remainder on the LAST EMI ---------- */
function autoSplit(balance, count, firstDate) {
  if (!isInt(balance) || balance < 0) throw new Error('Balance must be a whole number of rupees');
  if (!isInt(count) || count < 0) throw new Error('EMI count must be a whole number');
  if (count === 0) return [];
  if (!isValidDate(firstDate)) throw new Error('First due date is invalid');
  const base = Math.floor(balance / count);
  const rem = balance - base * count;
  return Array.from({ length: count }, (_, i) => ({
    amount_due: i === count - 1 ? base + rem : base,
    due_date: addMonths(firstDate, i),
  }));
}

/* ---------- Bring an existing plan to the fixed EMI count (used by scripts/normalize-emis.js) ----------
   Paid / part-paid EMIs are never touched. The still-untouched EMIs keep their combined amount and are re-split
   equally (rupee remainder on the last one), monthly from the first untouched EMI's due date, so that
   (locked EMIs + new EMIs) === fixed.  `touchedIds` = instalments that appear in any payment.            */
function planFixedEmis(instalments, fixed, touchedIds = new Set()) {
  const live = instalments.filter((i) => i.type === 'EMI' && !i.waived)
    .sort((a, b) => (a.due_date < b.due_date ? -1 : a.due_date > b.due_date ? 1 : (a.emi_number || 0) - (b.emi_number || 0)));
  if (live.length === fixed) return { status: 'already', count: live.length };
  const editable = live.filter((i) => !(i.amount_paid > 0) && !touchedIds.has(String(i.id || i._id)));
  const locked = live.filter((i) => !editable.includes(i));
  if (!editable.length) return { status: 'manual', count: live.length, reason: `all ${live.length} EMIs are already paid / part-paid (cannot add EMIs to a fully-paid plan)` };
  const need = fixed - locked.length;
  if (need < 1) return { status: 'manual', count: live.length, reason: `${locked.length} EMIs are already paid / part-paid, which leaves no room for a ${fixed}-EMI plan` };
  const pool = sum(editable, (i) => i.amount_due);
  if (pool < need) return { status: 'manual', count: live.length, reason: `only ${pool} rupees left to split over ${need} EMIs` };
  let first = editable[0].due_date;
  if (locked.length) { const lastLocked = locked[locked.length - 1].due_date; if (lastLocked > first) first = lastLocked; }
  return { status: 'fix', count: live.length, locked: locked.length, pool, emis: autoSplit(pool, need, first), old: editable.map((i) => ({ emi_number: i.emi_number, amount_due: i.amount_due, due_date: i.due_date })) };
}


/* ---------- Even out the EMIs that are not fully paid yet ----------
   Fixes plans where an old import / earlier re-split left one EMI heavy and the rest light (e.g. EMI 4 = 17,714 and
   EMIs 5-10 = 15,131). Fully-paid EMIs are never changed. All the other live EMIs (unpaid AND part-paid) keep their
   combined amount and are re-split equally, rupee remainder on the last one. Due dates are not touched, and the
   enrollment total stays identical. If a part-paid EMI has already received more than its new share, the plan is
   left for manual review. Pass `fixed` to also require the plan to have exactly that many live EMIs. */
function planEqualise(instalments, fixed = null) {
  const live = instalments.filter((i) => i.type === 'EMI' && !i.waived)
    .sort((a, b) => (a.due_date < b.due_date ? -1 : a.due_date > b.due_date ? 1 : (a.emi_number || 0) - (b.emi_number || 0)));
  if (fixed && live.length !== fixed) return { status: 'manual', reason: `has ${live.length} live EMIs, not ${fixed} (run normalize-emis first)` };
  const open = live.filter((i) => !((i.amount_paid || 0) >= i.amount_due && i.amount_due > 0));
  if (open.length < 2) return { status: 'ok' };
  const pool = sum(open, (i) => i.amount_due);
  const base = Math.floor(pool / open.length);
  const rem = pool - base * open.length;
  const changes = [];
  for (let k = 0; k < open.length; k++) {
    const target = k === open.length - 1 ? base + rem : base;
    const i = open[k];
    if ((i.amount_paid || 0) > target) return { status: 'manual', reason: `EMI ${i.emi_number} already has ${i.amount_paid} paid, more than its even share ${target}` };
    if (target !== i.amount_due) changes.push({ id: i.id || String(i._id), emi_number: i.emi_number, from: i.amount_due, to: target });
  }
  return changes.length ? { status: 'fix', pool, changes } : { status: 'ok' };
}

/* ---------- Plan validation: sum must equal balance exactly, dates ascending ---------- */
function validatePlan(balance, emis) {
  const errors = [];
  if (!Array.isArray(emis)) return ['EMI plan is missing'];
  emis.forEach((e, i) => {
    if (!isInt(e.amount_due) || e.amount_due <= 0) errors.push(`EMI ${i + 1}: amount must be a positive whole number`);
    if (!isValidDate(e.due_date)) errors.push(`EMI ${i + 1}: due date is invalid`);
  });
  if (errors.length) return errors;
  for (let i = 1; i < emis.length; i++) {
    if (emis[i].due_date < emis[i - 1].due_date) errors.push(`EMI ${i + 1}: due date must not be before EMI ${i}`);
  }
  const total = sum(emis, (e) => e.amount_due);
  if (total !== balance) {
    errors.push(`EMI amounts add up to ${total} but the balance due is ${balance} (difference ${balance - total})`);
  }
  return errors;
}

/* ---------- Instalment status (spec section 2). Never typed by hand. ---------- */
function instalmentState(i, today, rules = DEFAULT_RULES) {
  const grace = rules.grace_days ?? DEFAULT_RULES.grace_days;
  const paid = i.amount_paid || 0;
  const balance = Math.max(i.amount_due - paid, 0);

  if (i.waived) return { status: 'Waived', balance: 0, days_overdue: 0, days_late: 0, is_overdue: false };

  if (balance === 0) {
    const late = i.paid_on ? Math.max(diffDays(i.paid_on, i.due_date), 0) : 0;
    const onTime = late <= grace;
    return { status: onTime ? 'Paid on time' : 'Paid late', balance: 0, days_overdue: 0, days_late: onTime ? 0 : late, is_overdue: false };
  }

  const diff = diffDays(i.due_date, today); // due - today
  const days_overdue = diff < 0 ? -diff : 0;
  let status;
  if (paid > 0) status = 'Partially paid';
  else if (diff < 0) status = 'Overdue';
  else if (diff === 0) status = 'Due today';
  else if (diff <= 7) status = 'Due soon';
  else status = 'Upcoming';
  return { status, balance, days_overdue, days_late: 0, is_overdue: days_overdue > 0 };
}

/* ---------- Enrollment status: Active / Completed / Defaulter computed; the rest are manual ---------- */
function enrollmentStatus(enr, states, rules = DEFAULT_RULES) {
  if (MANUAL_STATUSES.includes(enr.manual_status)) return enr.manual_status;
  const live = states.filter((s) => s.status !== 'Waived');
  if (live.every((s) => s.balance === 0)) return 'Completed';
  const threshold = rules.defaulter_days ?? DEFAULT_RULES.defaulter_days;
  if (live.some((s) => s.days_overdue >= threshold)) return 'Defaulter';
  return 'Active';
}

/* Mutually exclusive dashboard bucket; a student is counted once (rule 6). */
function studentBucket(status, states) {
  if (status === 'Dropped' || status === 'Refunded') return 'dropped';
  if (status === 'Completed') return 'completed';
  if (status === 'Defaulter') return 'defaulter';
  if (states.some((s) => s.is_overdue)) return 'overdue';
  if (states.some((s) => s.status === 'Paid late')) return 'late';
  return 'on_time';
}

/* ---------- Payment allocation (spec section 8) ----------
   Chosen instalments first (in the order given), then everything else oldest first. */
function allocatePayment(amount, instalments, preferredIds = []) {
  const open = instalments
    .filter((i) => !i.waived && i.amount_due - (i.amount_paid || 0) > 0)
    .map((i) => ({ ...i, remaining: i.amount_due - (i.amount_paid || 0) }));
  const pref = preferredIds.map(String);
  const rank = (i) => {
    const p = pref.indexOf(String(i.id));
    return p === -1 ? pref.length : p;
  };
  open.sort((a, b) => rank(a) - rank(b) || (a.due_date < b.due_date ? -1 : a.due_date > b.due_date ? 1 : 0) || (a.emi_number || 0) - (b.emi_number || 0));
  let left = amount;
  const allocations = [];
  for (const i of open) {
    if (left <= 0) break;
    const take = Math.min(left, i.remaining);
    allocations.push({ instalment: i.id, amount: take });
    left -= take;
  }
  return { allocations, unapplied: left };
}

/* ---------- Rebuild amount_paid / paid_on from the payment ledger ----------
   Payments (and reversals, which carry negative allocations) are the source of truth. */
function recalcFromPayments(instalments, payments) {
  const ordered = [...payments].sort((a, b) => (a.payment_date < b.payment_date ? -1 : a.payment_date > b.payment_date ? 1 : new Date(a.createdAt || 0) - new Date(b.createdAt || 0)));
  const state = new Map(instalments.map((i) => [String(i.id), { amount_paid: 0, paid_on: null, due: i.amount_due }]));
  for (const p of ordered) {
    for (const a of p.allocations || []) {
      const s = state.get(String(a.instalment));
      if (!s) continue;
      s.amount_paid += a.amount;
      if (s.amount_paid >= s.due && s.due > 0) {
        if (!s.paid_on) s.paid_on = p.payment_date;
      } else {
        s.paid_on = null;
      }
    }
  }
  return state;
}

/* ---------- Templates (spec section 4.6) ---------- */
function renderTemplate(tpl = '', vars = {}) {
  return tpl.replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : ''));
}

function pickTemplateKey(state) {
  if (state.days_overdue >= 7) return 'overdue7';
  if (state.days_overdue >= 1) return 'overdue1';
  if (state.status === 'Due today') return 'due_today';
  return 'before3';
}

const fmtINR = (n) => '₹' + Number(n || 0).toLocaleString('en-IN');

const fmtDate = (s) => {
  if (!s) return '';
  const [y, m, d] = s.split('-');
  return `${d} ${['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][Number(m) - 1]} ${y}`;
};

function normalizePhone(p) {
  let s = String(p || '').replace(/[\s\-().]/g, '');
  if (/^\d{10}$/.test(s)) s = '+91' + s;
  if (/^91\d{10}$/.test(s)) s = '+' + s;
  if (/^00\d+$/.test(s)) s = '+' + s.slice(2);
  return s;
}
const isValidPhone = (p) => /^\+\d{8,15}$/.test(p);

module.exports = {
  DEFAULT_RULES, MANUAL_STATUSES, FIXED_EMIS_BY_PROGRAM, fixedEmiCount, maxEmiCount, computeFees, autoSplit, planFixedEmis, planEqualise, validatePlan, instalmentState,
  enrollmentStatus, studentBucket, allocatePayment, recalcFromPayments, renderTemplate,
  pickTemplateKey, fmtINR, fmtDate, normalizePhone, isValidPhone, sum,
};
