// Shopify Desk rules: pure functions only (no database, no network), so every rule can be unit-tested.
// An order moves: confirm (FU1 -> FU2 -> FU3) -> pending (Day 1 -> Day 2 -> Day 3) -> Cancel queue, or at any point
// to dispatch (confirmed / partial paid) or cancelled. Nothing is ever cancelled by the system: an order that nobody decided on
// (48 h in Pending, or no answer on the last Pending follow-up) waits in the Cancel queue until the team confirms or cancels it. The service (services/deskService.js) applies what this returns.
const { parseYmd } = require('./istTime');
const L = require('./labels');
const OK = require('./orderKey');
const { deferAfterHours } = require('./afterHours'); // a due time at or after 7 PM IST opens at 9 AM the next day

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const STAGES = ['confirm', 'pending', 'cancelq', 'partialq', 'refundq', 'dispatch', 'dispatched', 'cancelled'];
const ACTIONS = ['dnp', 'confirm', 'cancel', 'partial_paid', 'dispatch', 'restore', 'to_partialq', 'ppq_followup', 'to_cancelq', 'to_refundq', 'refund_process', 'refund_inform'];
const MAX_FU = 3;
const DUE_GRACE_MS = 60 * 1000; // a "No answer" tapped a few seconds before the timer hits zero is fine

const DEFAULT_CANCEL_REASONS = [
  'Customer not interested', 'Ordered by mistake', 'Wrong number / fake order', 'Duplicate order', 'Price / COD charges',
  'Address not serviceable', 'Found cheaper elsewhere', 'Delivery too slow', 'Other',
];
const DEFAULT_TEMPLATE = 'Hello {name}, this is MySoulSchool. We tried calling you about your order {order} ({items}) worth ₹{amount}. Please reply here to confirm your order, or tell us a good time to call. Thank you!';

const httpErr = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });

// ------------------------------------------------------------------------------------------------ settings
// confirmHours: FU1 is due this many hours after the order was placed; FU2 this many hours after FU1 was answered "DNP"; FU3 after FU2's DNP.
// pendingHours: the same idea for Pending orders, also in hours: Day 1 is due this many hours after the order moved to Pending (after the FU3 DNP),
//   Day 2 this many hours after Day 1 was answered "DNP", Day 3 after Day 2's DNP. (48, 24, 24 is fine: they are gaps, not a running total.)
// labels: only the names an admin changed (see lib/labels.js).
const DEFAULT_CONFIG = {
  startFrom: null, confirmHours: [0, 2, 4], pendingHours: [24, 24, 24],
  // An order still in Pending this many hours after it moved there goes to the Cancel queue, where the team takes the final decision.
  cancelQueueHours: 48,
  cancelReasons: DEFAULT_CANCEL_REASONS, requireScreenshot: true, whatsappTemplate: DEFAULT_TEMPLATE, labels: {},
  // true: a partial payment cancels the order and the team creates "#1300-C" in Shopify for the balance; that order enters the Dispatch queue by itself.
  // false: the old way (the same order goes to dispatch and the paid amount is written onto it in Shopify).
  partialReplace: true,
  // How the "-C" balance order is made (only when partialReplace is true). "shopify": the team cancels the order in Shopify and creates it there.
  // "shiprocket": the website creates "#1300-C" in Shiprocket itself and cancels "#1300" there; nothing is done in Shopify. It needs SHIPROCKET_PARTIAL_SYNC=live on the
  // server ("dry" only works it out). When Shiprocket cannot do it, the team is told to do it the Shopify way.
  partialVia: 'shopify',
};

// Settings saved before pending follow-ups moved to hours kept a running total in days (1 / 2 / 3 = Day 1, Day 2, Day 3 after it moved to Pending).
// Turn that into the same timing as hour gaps (24 / 24 / 24) so nothing changes for orders already in the queue.
function migrateConfig(cur = {}) {
  const out = { ...cur };
  if (!Array.isArray(out.pendingHours) && Array.isArray(out.pendingDays) && out.pendingDays.length === MAX_FU) {
    const d = out.pendingDays.map(Number);
    out.pendingHours = [d[0] * 24, (d[1] - d[0]) * 24, (d[2] - d[1]) * 24].map((n) => Math.max(0, Math.round(n * 100) / 100));
  }
  delete out.pendingDays;
  return out;
}

function normaliseConfig(body = {}, current = DEFAULT_CONFIG) {
  const next = { ...DEFAULT_CONFIG, ...migrateConfig(current) };
  const nums = (v, label, { min, max, ascending = false }) => {
    if (!Array.isArray(v) || v.length !== MAX_FU) throw httpErr(400, `${label}: enter three numbers`);
    const out = v.map(Number);
    out.forEach((n, i) => { if (!Number.isFinite(n) || n < min || n > max) throw httpErr(400, `${label} ${i + 1}: enter a number from ${min} to ${max}`); });
    if (ascending && !(out[0] < out[1] && out[1] < out[2])) throw httpErr(400, `${label}: each follow-up must come on a later day than the one before`);
    return out.map((n) => Math.round(n * 100) / 100);
  };
  if (body.confirmHours !== undefined) next.confirmHours = nums(body.confirmHours, 'Confirm follow-up hours', { min: 0, max: 720 });
  if (body.pendingHours !== undefined) next.pendingHours = nums(body.pendingHours, 'Pending follow-up hours', { min: 0, max: 720 });
  if (body.cancelQueueHours !== undefined) {
    const h = Number(body.cancelQueueHours);
    if (!Number.isFinite(h) || h < 1 || h > 720) throw httpErr(400, 'Cancel queue hours: enter a number from 1 to 720');
    next.cancelQueueHours = Math.round(h * 100) / 100;
  }
  if (body.labels !== undefined) next.labels = L.normaliseLabels(body.labels, next.labels, (m) => { throw httpErr(400, m); });
  if (body.cancelReasons !== undefined) {
    const list = [...new Set((Array.isArray(body.cancelReasons) ? body.cancelReasons : []).map((s) => String(s).trim()).filter(Boolean))];
    if (!list.length || list.length > 30) throw httpErr(400, 'Keep between 1 and 30 cancellation reasons');
    if (list.some((s) => s.length > 60)) throw httpErr(400, 'A cancellation reason can be at most 60 characters');
    next.cancelReasons = list;
  }
  if (body.requireScreenshot !== undefined) next.requireScreenshot = !!body.requireScreenshot;
  if (body.partialReplace !== undefined) next.partialReplace = !!body.partialReplace;
  if (body.partialVia !== undefined) next.partialVia = body.partialVia === 'shiprocket' ? 'shiprocket' : 'shopify';
  if (body.whatsappTemplate !== undefined) {
    const t = String(body.whatsappTemplate).trim();
    if (!t || t.length > 1000) throw httpErr(400, 'The WhatsApp message must be between 1 and 1000 characters');
    next.whatsappTemplate = t;
  }
  if (body.startFrom !== undefined) {
    if (!parseYmd(body.startFrom)) throw httpErr(400, 'Start date must look like 2026-10-16');
    next.startFrom = body.startFrom;
  }
  return next;
}

// ------------------------------------------------------------------------------------------------ phone and WhatsApp
// Indian mobile numbers arrive as "+91 98765 43210", "09876543210", "9876543210" ...: keep the last 10 digits.
function tenDigits(raw) {
  const d = String(raw || '').replace(/\D/g, '');
  return d.length >= 10 ? d.slice(-10) : null;
}
const dialNumber = (raw) => { const t = tenDigits(raw); return t ? `+91${t}` : null; };
function renderTemplate(tpl, v) {
  const out = String(tpl || '')
    // Shopify order names already start with "#" (#3539), so a template written "#{order}" printed "##3539": keep exactly one.
    .replace(/#+\{order\}/g, '{order}')
    .replace(/\{(name|order|items|amount|balance)\}/g, (_, k) => (v[k] === undefined || v[k] === null ? '' : String(v[k])));
  // WhatsApp bolds with ONE asterisk each side (*word*). Markdown-style **word** shows the stray asterisks, so fold it down.
  return out.replace(/\*{2,}([^*\n]+?)\*{2,}/g, '*$1*');
}
function waLink(raw, text) {
  const t = tenDigits(raw);
  return t ? `https://wa.me/91${t}?text=${encodeURIComponent(text || '')}` : null;
}
const firstName = (n) => String(n || '').trim().split(/\s+/)[0] || 'there';

// ------------------------------------------------------------------------------------------------ money
const rupees = (n) => (n == null ? null : Math.round(Number(n) * 100) / 100);
// What the courier still has to collect: nothing for a paid order, otherwise the total minus any partial payment.
function collectAmount(total, financialStatus, partial) {
  if (total == null) return null;
  if (/^paid$/i.test(financialStatus || '')) return 0;
  return rupees(Math.max(0, total - ((partial && partial.amount) || 0)));
}

// ------------------------------------------------------------------------------------------------ labels
const hasPartial = (d) => !!(d && d.partial && d.partial.amount > 0); // Mongoose returns {} for an unset nested object: test the amount, not the object
// fuLabel is the fixed name ('FU1', 'Day 2') that the history and the Overview key on. Whatever an admin renames it to is applied only when showing it (fuName).
const fuLabel = (d) => (d.stage === 'confirm' ? `FU${d.fuNo}` : d.stage === 'pending' ? `Day ${d.fuNo}` : d.stage === 'partialq' ? `PP${d.fuNo}` : '');
const STAGE_LABEL = { confirm: 'Confirm queue', pending: 'Pending', cancelq: 'Cancel queue', partialq: 'Partial-pay queue', refundq: 'Refund queue', dispatch: 'Dispatch queue', dispatched: 'Dispatched', cancelled: 'Cancelled' };
function statusLabel(d, labels) {
  const n = (k) => L.labelOf(labels, k);
  if (!d || d.stage === 'none') return n('stageNone');
  if (d.stage === 'confirm') return `${n('stageConfirm')} · ${L.fuName(labels, `FU${d.fuNo}`)}`;
  if (d.stage === 'pending') return `${n('stagePending')} · ${L.fuName(labels, `Day ${d.fuNo}`)}`;
  if (d.stage === 'cancelq') return n('stageCancelq');
  if (d.stage === 'partialq') return `Partial-pay queue · FU${d.fuNo}`;
  if (d.stage === 'refundq') return `${n('stageRefundq')} · ${d.refund && d.refund.step === 'inform' ? 'Inform the customer' : 'Process refund'}`;
  if (d.stage === 'dispatch' && d.replacementOf) return `Auto-confirmed (${OK.suffixOf(d.orderId) || '-C'}) · ${n('stageDispatch').toLowerCase()}`;
  if (d.stage === 'dispatch') return hasPartial(d) ? `${n('payPartial')} · ${n('stageDispatch').toLowerCase()}` : `${n('actConfirm')} · ${n('stageDispatch').toLowerCase()}`;
  if (d.stage === 'dispatched') return hasPartial(d) ? `${n('payPartial')} · ${n('stageDispatched').toLowerCase()}` : n('stageDispatched');
  return n('stageCancelled');
}

// ------------------------------------------------------------------------------------------------ first state of a new order
function initialState(order, config, now = new Date()) {
  const fu1 = L.fuName(config.labels, 'FU1');
  const orderAt = order.createdAt ? new Date(order.createdAt) : now;
  if (order.cancelledAt) {
    return {
      orderId: order.orderId, orderAt, stage: 'cancelled', fuNo: 0, dueAt: null,
      cancel: { reason: 'Cancelled in Shopify', note: '', at: new Date(order.cancelledAt), byName: 'Shopify', auto: true, fromStage: 'confirm' },
      log: [{ at: now, by: 'Shopify', action: 'shopify_cancel', stage: 'confirm', fu: '', label: 'Order was cancelled in Shopify' }],
    };
  }
  // "#1300-C": the order the team creates after a partial payment on #1300. The customer was already spoken to and has paid part,
  // so it skips the confirm queue completely: confirmed on arrival and straight at the first Dispatch step (Generate label / packing slip).
  if (order.replacementOf) {
    const name = order.name || OK.displayName(order.orderId);
    return {
      orderId: order.orderId, orderAt, stage: 'dispatch', fuNo: 0, dueAt: null,
      confirmedAt: now, confirmedAtFu: 'Partial -C', confirmedBy: 'System', confirmedVia: 'partial_c',
      replacementOf: order.replacementOf,
      log: [
        { at: now, by: 'System', byId: 'system', action: 'enter_queue', stage: 'dispatch', fu: '', label: `${name} replaces #${order.replacementOf} (partial payment): entered the Dispatch queue`, via: 'partial_c' },
        { at: new Date(now.getTime() + 1), by: 'System', byId: 'system', action: 'confirm', stage: 'dispatch', fu: '', label: `Confirmed automatically (${name} is the balance order of #${order.replacementOf})`, via: 'partial_c' },
      ],
    };
  }
  return {
    orderId: order.orderId, orderAt, stage: 'confirm', fuNo: 1, dueAt: deferAfterHours(new Date(orderAt.getTime() + config.confirmHours[0] * HOUR)),
    log: [{ at: now, by: 'System', action: 'enter_queue', stage: 'confirm', fu: 'FU1', label: `Order entered the confirm queue (${fu1})` }],
  };
}


// ------------------------------------------------------------------------------------------------ refunds
// Refund queue (stage 'refundq'): a prepaid or partial-paid order the team has to refund. Two steps, always in this order:
//   1. Process refund  - a person refunds the money (Shopify / Razorpay) and confirms it here. The website then cancels the order in
//                        Shiprocket, Shipway and Shopify and adds the Shopify tag "team-refund".
//   2. Inform the customer - a person tells the customer. The order then closes as Cancelled (reason "Refunded").
// The money itself is never moved by this app: a refund is a money decision for a person.
const REFUND_FROM = ['confirm', 'pending', 'cancelq', 'partialq', 'dispatch'];
const REFUND_TAG = 'team-refund';
const plain = (o) => (o && o.toObject ? o.toObject() : o) || {};
// Handed to the courier (or past it): the parcel is moving, so it cannot be cancelled. It is refunded after it comes back (RTO), not from here.
const withCourier = (d) => !!(d && (d.stage === 'dispatched' || (d.stage === 'dispatch' && d.dq && (d.dq.step === 'done' || (d.dq.handover && d.dq.handover.at)))));
// order: { financialStatus, total } from Shopify. -> { kind: 'prepaid' | 'partial', amount } or null when nothing was paid up front.
function refundInfo(doc, order = {}) {
  if (!doc) return null;
  const fs = String(order.financialStatus || '').toUpperCase();
  if (fs === 'PAID') return { kind: 'prepaid', amount: order.total == null ? null : rupees(order.total) };
  if (hasPartial(doc)) return { kind: 'partial', amount: rupees(doc.partial.amount) };
  if (doc.paidEarlier > 0) return { kind: 'partial', amount: rupees(doc.paidEarlier) }; // a "-C" twin: the advance was paid on the original order
  if (fs === 'PARTIALLY_PAID') return { kind: 'partial', amount: null };
  return null;
}
// The card shows the button only when this is non-null.
const refundable = (doc, order) => (doc && REFUND_FROM.includes(doc.stage) && !withCourier(doc) ? refundInfo(doc, order) : null);

// ------------------------------------------------------------------------------------------------ transitions
const isActive = (d) => d.stage === 'confirm' || d.stage === 'pending';
// The Partial-Pay queue is worked by hand like the hold queue: three logged follow-up calls, then the order is confirmed automatically.
// A person can still decide earlier (confirmed, partial paid, cancelled) from there.
const canDecide = (d) => isActive(d) || d.stage === 'partialq' || d.stage === 'cancelq';
// Pending orders that nobody decided on within cancelQueueHours of moving to Pending go to the Cancel queue (the service sweeps for them).
function cancelQueueDue(d, config = DEFAULT_CONFIG, now = new Date()) {
  if (!d || d.stage !== 'pending') return false;
  const since = d.pendingSince || d.lastDnpAt; // never guess from the order date: an order with no Pending time is left alone
  if (!since) return false;
  const hours = Number(config.cancelQueueHours) > 0 ? Number(config.cancelQueueHours) : DEFAULT_CONFIG.cancelQueueHours;
  return now.getTime() - new Date(since).getTime() >= hours * HOUR;
}
const cancelQueueSet = (doc, fu, now) => ({ stage: 'cancelq', fuNo: 0, dueAt: null, cancelQueue: { at: now, fromStage: doc.stage, fromFu: fu } });
const PP_MAX = 3;

// Returns { set, entries } for one person's action, or throws an error with a plain-language message.
// doc: the current desk record. order: { total, orderId }. input: what the form sent. who: { id, name }.
function transition(doc, action, input = {}, config = DEFAULT_CONFIG, who = { id: 'system', name: 'System' }, order = {}, now = new Date()) {
  if (!ACTIONS.includes(action)) throw httpErr(400, 'Unknown action');
  const fu = fuLabel(doc); // fixed name, stored in the history
  const shown = L.fuName(config.labels, fu); // what the team currently calls it, used in the plain-language lines
  const base = { at: now, by: who.name, byId: who.id, stage: doc.stage, fu };
  const wrong = () => httpErr(409, `Order #${doc.orderId} is already ${STAGE_LABEL[doc.stage].toLowerCase()}. Refresh to see its latest status.`);

  if (action === 'dnp') {
    if (!isActive(doc)) throw wrong();
    const shared = input.whatsappShared;
    if (shared !== true && shared !== false && shared !== 'yes' && shared !== 'no') throw httpErr(400, 'Say whether the WhatsApp message was shared: Yes or No');
    const wa = shared === true || shared === 'yes';
    if (doc.dueAt && now.getTime() + DUE_GRACE_MS < new Date(doc.dueAt).getTime()) throw httpErr(409, `${shown} is not due yet. It opens at ${new Date(doc.dueAt).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false, hourCycle: 'h23', timeZone: 'Asia/Kolkata' })}.`);
    const entry = { ...base, action: 'dnp', whatsappShared: wa, label: `${shown}: did not pick up · WhatsApp ${wa ? 'shared' : 'not shared'}` };
    const bumped = { lastDnpAt: now, dnpCount: (doc.dnpCount || 0) + 1 };
    if (doc.stage === 'confirm' && doc.fuNo < MAX_FU) {
      const dueAt = deferAfterHours(new Date(now.getTime() + config.confirmHours[doc.fuNo] * HOUR)); // FU2 uses confirmHours[1], FU3 uses [2]
      return { set: { ...bumped, fuNo: doc.fuNo + 1, dueAt }, entries: [entry] };
    }
    if (doc.stage === 'confirm') { // third DNP: out of the confirm queue
      const dueAt = deferAfterHours(new Date(now.getTime() + config.pendingHours[0] * HOUR));
      const names = [1, 2, 3].map((n) => L.fuName(config.labels, `FU${n}`));
      return { set: { ...bumped, stage: 'pending', fuNo: 1, pendingSince: now, dueAt }, entries: [entry, { at: new Date(now.getTime() + 1), by: 'System', stage: 'pending', fu: 'Day 1', action: 'to_pending', label: `No answer on ${names[0]}, ${names[1]} and ${names[2]}: moved to ${L.labelOf(config.labels, 'tabPending')}` }] };
    }
    if (doc.fuNo < MAX_FU) {
      const dueAt = deferAfterHours(new Date(now.getTime() + config.pendingHours[doc.fuNo] * HOUR)); // Day 2 uses pendingHours[1], Day 3 uses [2]: hours after the previous no-answer
      return { set: { ...bumped, fuNo: doc.fuNo + 1, dueAt }, entries: [entry] };
    }
    // The last pending follow-up also got no answer: the order goes to the Cancel queue, where the team decides. The system never cancels it.
    return {
      set: { ...bumped, ...cancelQueueSet(doc, fu, now) },
      entries: [entry, { at: new Date(now.getTime() + 1), by: 'System', byId: 'system', stage: 'cancelq', fu: '', action: 'to_cancelq', label: `No answer after 6 follow-ups: moved to ${L.labelOf(config.labels, 'tabCancelq')} for a final decision` }],
    };
  }

  // The 48-hour rule (run by the service's sweep, not by a person): still in Pending, nobody decided.
  if (action === 'to_cancelq') {
    if (doc.stage !== 'pending') throw wrong();
    return {
      set: cancelQueueSet(doc, fu, now),
      entries: [{ at: now, by: 'System', byId: 'system', stage: 'cancelq', fu: '', action: 'to_cancelq', label: `Not confirmed or cancelled within ${config.cancelQueueHours || DEFAULT_CONFIG.cancelQueueHours} hours of moving to ${L.labelOf(config.labels, 'tabPending')}: moved to ${L.labelOf(config.labels, 'tabCancelq')} for a final decision` }],
    };
  }

  if (action === 'to_partialq') {
    if (!isActive(doc)) throw wrong();
    const note = String(input.note || '').trim().slice(0, 300);
    const partialQueue = { at: now, byName: who.name, byId: who.id, fromStage: doc.stage, fromFu: fu, note, calls: 0 };
    return { set: { stage: 'partialq', fuNo: 1, dueAt: null, partialQueue }, entries: [{ ...base, action: 'to_partialq', label: `Sent to the Partial-pay queue from ${shown}${note ? ` · ${note}` : ''}` }] };
  }

  if (action === 'ppq_followup') {
    if (doc.stage !== 'partialq') throw wrong();
    const note = String(input.note || '').trim().slice(0, 300);
    const n = doc.fuNo >= 1 && doc.fuNo <= PP_MAX ? doc.fuNo : 1;
    const calls = ((doc.partialQueue && doc.partialQueue.calls) || 0) + 1;
    const pq = { ...((doc.partialQueue && (doc.partialQueue.toObject ? doc.partialQueue.toObject() : doc.partialQueue)) || {}), calls, fuAt: now, fuByName: who.name, fuNote: note || null };
    const entry = { ...base, fu: `PP${n}`, action: 'ppq_followup', label: `Partial-pay follow-up ${n} of ${PP_MAX} done${note ? ` · ${note}` : ''}` };
    if (n < PP_MAX) return { set: { fuNo: n + 1, partialQueue: pq }, entries: [entry] };
    // third follow-up logged: the order is confirmed automatically and goes to the Dispatch queue
    return {
      set: { stage: 'dispatch', fuNo: 0, dueAt: null, confirmedAt: now, confirmedAtFu: `PP${n}`, confirmedBy: 'System', confirmedVia: 'partialq_auto', partialQueue: { ...pq, autoConfirmed: true } },
      entries: [entry, { at: new Date(now.getTime() + 1), by: 'System', byId: 'system', stage: 'dispatch', fu: `PP${n}`, action: 'confirm', via: 'partialq_auto', label: `Confirmed automatically after ${PP_MAX} Partial-pay follow-ups` }],
    };
  }


  if (action === 'to_refundq') {
    if (withCourier(doc)) throw httpErr(409, `Order #${doc.orderId} is already with the courier and cannot be cancelled. Refund it after it comes back (RTO).`);
    if (!REFUND_FROM.includes(doc.stage)) throw wrong();
    const info = refundInfo(doc, order);
    if (!info) throw httpErr(400, 'Only prepaid or partial-paid orders can go to the Refund queue.');
    const note = String(input.note || '').trim().slice(0, 300);
    if (note.length < 3) throw httpErr(400, 'Add a note: why is this order being refunded?');
    const from = fu ? shown : STAGE_LABEL[doc.stage];
    const refund = { at: now, byName: who.name, byId: who.id, fromStage: doc.stage, fromFu: fu, kind: info.kind, amount: info.amount, note, step: 'process' };
    return { set: { stage: 'refundq', fuNo: 0, dueAt: null, refund }, entries: [{ ...base, action: 'to_refundq', label: `Sent to the Refund queue from ${from} · ${note}` }] };
  }

  if (action === 'refund_process') {
    if (doc.stage !== 'refundq' || !doc.refund || doc.refund.step !== 'process') throw wrong();
    const amount = rupees(input.amount);
    if (!(amount > 0)) throw httpErr(400, 'Enter the amount you refunded.');
    if (order.total != null && amount > Number(order.total) + 0.01) throw httpErr(400, `The refund cannot be more than the order total (₹${order.total}).`);
    const ref = String(input.ref || '').trim().slice(0, 120);
    const refund = { ...plain(doc.refund), step: 'inform', amount, ref, processedAt: now, processedBy: who.name, processedById: who.id };
    return { set: { refund }, entries: [{ ...base, stage: 'refundq', fu: '', action: 'refund_process', amount, label: `Refund of ₹${amount} done${ref ? ` · ref ${ref}` : ''}. Order is being cancelled in Shiprocket, Shipway and Shopify (tag ${REFUND_TAG})` }] };
  }

  if (action === 'refund_inform') {
    if (doc.stage !== 'refundq' || !doc.refund || doc.refund.step !== 'inform') throw wrong();
    const via = ['whatsapp', 'call', 'email'].includes(input.via) ? input.via : '';
    const note = String(input.note || '').trim().slice(0, 300);
    const prev = plain(doc.refund);
    const refund = { ...prev, informedAt: now, informedBy: who.name, informedById: who.id, informVia: via, informNote: note };
    const cancel = { reason: 'Refunded', note: prev.note || '', at: now, byName: who.name, auto: false, fromStage: prev.fromStage || '', refunded: true };
    return { set: { stage: 'cancelled', fuNo: 0, dueAt: null, refund, cancel }, entries: [{ ...base, stage: 'refundq', fu: '', action: 'refund_inform', label: `Customer informed about the refund${via ? ` (${via})` : ''}${note ? ` · ${note}` : ''}. Order closed as Cancelled (Refunded)` }] };
  }

  if (action === 'confirm') {
    if (!canDecide(doc)) throw wrong();
    const viaWa = input.via === 'team_whatsapp';
    return { set: { stage: 'dispatch', fuNo: 0, dueAt: null, confirmedAt: now, confirmedAtFu: fu, confirmedBy: who.name, confirmedVia: viaWa ? 'team_whatsapp' : '' }, entries: [{ ...base, action: 'confirm', ...(viaWa ? { via: 'team_whatsapp' } : {}), label: viaWa ? `Confirmed via Team WhatsApp on ${shown}` : `Confirmed on ${shown}` }] };
  }

  if (action === 'partial_paid') {
    if (!canDecide(doc)) throw wrong();
    const amount = Number(input.amount);
    if (!Number.isFinite(amount) || amount <= 0) throw httpErr(400, 'Enter how much the customer has paid');
    if (order.total != null && amount >= order.total) throw httpErr(400, `That is the whole order amount (₹${order.total}). Use Confirmed instead of Partial paid.`);
    const notes = String(input.notes || '').trim().slice(0, 500);
    if (config.requireScreenshot && !input.screenshotId) throw httpErr(400, 'Attach the payment screenshot');
    const partial = { amount: rupees(amount), balance: order.total != null ? rupees(order.total - amount) : null, notes, screenshotId: input.screenshotId || null, at: now, byName: who.name, fromFu: fu };
    if (config.partialReplace !== false && order.orderId != null) {
      // The team now cancels this order in Shopify and creates its "-C" twin for the balance. This order leaves every queue at once, so nobody
      // can make a packing slip for an order that is about to be cancelled. The twin arrives from Shopify and enters Dispatch by itself.
      const next = OK.displayName(OK.replacementIdFor(order.orderId, OK.replacementNo(order.orderId) + 1));
      const orderName = OK.displayName(order.orderId);
      const bal = partial.balance != null ? ` for ₹${partial.balance}` : '';
      return {
        set: {
          stage: 'cancelled', fuNo: 0, dueAt: null, partial,
          replacement: { awaiting: true, expectedName: next, expectedTotal: partial.balance, at: now },
          cancel: { reason: `Partial payment: replaced by ${next}`, note: '', at: now, byName: who.name, auto: false, fromStage: doc.stage, replaced: true },
        },
        entries: [{ ...base, action: 'partial_paid', amount: partial.amount, label: `Partial paid on ${shown}: ₹${partial.amount} received${partial.balance != null ? `, ₹${partial.balance} to collect` : ''}${notes ? ` · ${notes}` : ''}. Next: cancel ${orderName} in Shopify and create ${next}${bal}` }],
      };
    }
    return {
      set: { stage: 'dispatch', fuNo: 0, dueAt: null, confirmedAt: now, confirmedAtFu: fu, confirmedBy: who.name, partial },
      entries: [{ ...base, action: 'partial_paid', amount: partial.amount, label: `Partial paid on ${shown}: ₹${partial.amount} received${partial.balance != null ? `, ₹${partial.balance} to collect` : ''}${notes ? ` · ${notes}` : ''}` }],
    };
  }

  if (action === 'cancel') {
    if (!(canDecide(doc) || doc.stage === 'dispatch')) throw wrong();
    const reason = String(input.reason || '').trim();
    if (reason.length < 2) throw httpErr(400, 'Enter the reason for cancelling this order');
    if (reason.length > 120) throw httpErr(400, 'Keep the cancellation reason under 120 characters');
    const note = String(input.note || '').trim().slice(0, 500);
    return {
      set: { stage: 'cancelled', fuNo: 0, dueAt: null, cancel: { reason, note, at: now, byName: who.name, auto: false, fromStage: doc.stage } },
      entries: [{ ...base, action: 'cancel', reason, label: `Cancelled: ${reason}${note ? ` · ${note}` : ''}` }],
    };
  }

  if (action === 'dispatch') {
    if (doc.stage !== 'dispatch') throw wrong();
    const awb = String(input.awb || '').trim().slice(0, 60);
    const courier = String(input.courier || '').trim().slice(0, 60);
    const note = String(input.note || '').trim().slice(0, 300);
    return {
      set: { stage: 'dispatched', dispatch: { at: now, byName: who.name, awb, courier, note } },
      entries: [{ ...base, action: 'dispatch', label: `Dispatched${courier ? ` via ${courier}` : ''}${awb ? ` · AWB ${awb}` : ''}` }],
    };
  }

  // restore (admin only; the route enforces that): undo a cancellation and start the confirm queue again at FU1
  if (doc.stage !== 'cancelled') throw wrong();
  return {
    set: { stage: 'confirm', fuNo: 1, dueAt: deferAfterHours(now), cancel: null, partial: null, replacement: null, pendingSince: null, restoredAt: now },
    entries: [{ ...base, action: 'restore', stage: 'cancelled', label: `Restored to the confirm queue (${L.fuName(config.labels, 'FU1')})` }],
  };
}

// ------------------------------------------------------------------------------------------------ analytics
// rows: [{ desk, total }] for orders placed in the window. Returns every number the Overview tab shows.
function overviewStats(rows, now = new Date()) {
  const stageCount = { none: 0, confirm: 0, pending: 0, cancelq: 0, partialq: 0, refundq: 0, dispatch: 0, dispatched: 0, cancelled: 0 };
  const money = { all: 0, confirmed: 0, cancelled: 0, open: 0, collected: 0, balance: 0 };
  const byFu = {}; const ensure = (k) => (byFu[k] = byFu[k] || { fu: k, confirmed: 0, partial: 0, cancelled: 0, dnp: 0, whatsappYes: 0, whatsappNo: 0 });
  ['FU1', 'FU2', 'FU3', 'Day 1', 'Day 2', 'Day 3'].forEach(ensure);
  const reasons = new Map(); const agents = new Map(); let autoCancelled = 0; let manualCancelled = 0;
  let decided = 0; let decideMs = 0; let dueNow = 0; let overdue = 0; let confirmedNow = 0; let totalOrders = 0; let partialCount = 0;
  const agent = (n) => { if (!agents.has(n)) agents.set(n, { name: n, calls: 0, confirmed: 0, partial: 0, cancelled: 0, dnp: 0, dispatched: 0 }); return agents.get(n); };
  for (const { desk: d, total } of rows) {
    const replaced = !!(d && d.stage === 'cancelled' && d.cancel && d.cancel.replaced); // partial-paid original: its "-C" twin is the order that counts, so it is not counted twice
    if (!replaced) totalOrders++;
    const t = total || 0; if (!replaced) money.all += t;
    if (!d) { stageCount.none++; continue; }
    if (!replaced) stageCount[d.stage] = (stageCount[d.stage] || 0) + 1;
    if (replaced) { /* counted through its -C twin */ }
    else if (d.stage === 'cancelled') { money.cancelled += t; const c = d.cancel || {}; if (c.auto) autoCancelled++; else manualCancelled++; const r = c.reason || 'No reason'; reasons.set(r, (reasons.get(r) || { reason: r, count: 0, value: 0 })); reasons.get(r).count++; reasons.get(r).value += t; }
    else if (d.stage === 'dispatch' || d.stage === 'dispatched') { money.confirmed += t; confirmedNow++; }
    else money.open += t;
    if (hasPartial(d)) { partialCount++; money.collected += d.partial.amount || 0; if (d.stage !== 'cancelled') money.balance += d.partial.balance || 0; }
    if (isActive(d) && d.dueAt) { const ms = new Date(d.dueAt).getTime() - now.getTime(); if (ms <= 0) { dueNow++; if (ms < -2 * HOUR) overdue++; } }
    let firstDecision = null;
    for (const e of d.log || []) {
      const slot = e.fu && byFu[e.fu];
      if (e.action === 'dnp' && slot) { slot.dnp++; if (e.whatsappShared) slot.whatsappYes++; else slot.whatsappNo++; }
      if (slot && e.action === 'confirm') slot.confirmed++;
      if (slot && e.action === 'partial_paid') slot.partial++;
      if (slot && e.action === 'cancel') slot.cancelled++;
      if (['confirm', 'partial_paid', 'cancel'].includes(e.action) && !firstDecision) firstDecision = e;
      if (e.by && e.by !== 'System' && e.by !== 'Shopify') {
        const a = agent(e.by);
        if (e.action === 'dnp') { a.dnp++; a.calls++; }
        else if (e.action === 'confirm') { a.confirmed++; a.calls++; }
        else if (e.action === 'partial_paid') { a.partial++; a.calls++; }
        else if (e.action === 'cancel') { a.cancelled++; a.calls++; }
        else if (e.action === 'ppq_followup') { a.calls++; }
        else if (e.action === 'dispatch') a.dispatched++;
      }
    }
    if (firstDecision && d.orderAt) { decided++; decideMs += Math.max(0, new Date(firstDecision.at).getTime() - new Date(d.orderAt).getTime()); }
  }
  const pct = (n, dn) => (dn ? (n / dn) * 100 : null);
  const handled = stageCount.dispatch + stageCount.dispatched + stageCount.cancelled; // orders with a final decision
  return {
    totalOrders, stageCount, money: Object.fromEntries(Object.entries(money).map(([k, v]) => [k, rupees(v)])),
    confirmRate: pct(stageCount.dispatch + stageCount.dispatched, totalOrders), cancelRate: pct(stageCount.cancelled, totalOrders),
    pendingRate: pct(stageCount.pending, totalOrders), partialCount,
    handled, autoCancelled, manualCancelled, dueNow, overdue,
    avgDecisionHours: decided ? decideMs / decided / HOUR : null,
    byFu: Object.values(byFu),
    reasons: [...reasons.values()].sort((a, b) => b.count - a.count).map((r) => ({ ...r, value: rupees(r.value) })),
    agents: [...agents.values()].sort((a, b) => b.calls - a.calls),
    confirmedNow,
  };
}

module.exports = {
  HOUR, DAY, STAGES, ACTIONS, MAX_FU, DEFAULT_CONFIG, DEFAULT_CANCEL_REASONS, DEFAULT_TEMPLATE, STAGE_LABEL,
  httpErr, normaliseConfig, tenDigits, dialNumber, renderTemplate, waLink, firstName, rupees, collectAmount,
  fuLabel, hasPartial, refundInfo, refundable, withCourier, REFUND_TAG, statusLabel, initialState, transition, isActive, cancelQueueDue, overviewStats, migrateConfig,
  DEFAULT_LABELS: L.DEFAULT_LABELS, LABEL_GROUPS: L.GROUPS, labelOf: L.labelOf, fuName: L.fuName,
};
