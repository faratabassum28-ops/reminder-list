const test = require('node:test');
const assert = require('node:assert/strict');
const D = require('../src/lib/desk');

const conf = D.normaliseConfig({}, { ...D.DEFAULT_CONFIG, startFrom: '2026-10-01' });
const who = { id: 'u1', name: 'Asha' };
const t0 = new Date('2026-10-16T06:00:00Z');
const base = (o = {}) => ({ orderId: 1500, stage: 'confirm', fuNo: 1, log: [], ...o });
const apply = (doc, t) => ({ ...doc, ...t.set, log: [...doc.log, ...t.entries] });
const go = (doc, action, input, o = { total: 1000, financialStatus: 'PAID' }) => apply(doc, D.transition(doc, action, input, conf, who, o, t0));

test('a prepaid order can be sent to the Refund queue with a note', () => {
  const d = go(base(), 'to_refundq', { note: 'Customer changed mind' });
  assert.equal(d.stage, 'refundq'); assert.equal(d.refund.step, 'process');
  assert.equal(d.refund.kind, 'prepaid'); assert.equal(d.refund.amount, 1000);
});

test('the note is required', () => {
  assert.throws(() => D.transition(base(), 'to_refundq', { note: ' ' }, conf, who, { total: 1000, financialStatus: 'PAID' }, t0), /note/i);
});

test('a COD order with nothing paid cannot be refunded', () => {
  assert.throws(() => D.transition(base(), 'to_refundq', { note: 'x y z' }, conf, who, { total: 1000, financialStatus: 'PENDING' }, t0), /prepaid or partial/i);
});

test('a partial-paid order refunds what was paid', () => {
  const d = go(base({ partial: { amount: 300, balance: 700 } }), 'to_refundq', { note: 'wants refund' }, { total: 1000, financialStatus: 'PENDING' });
  assert.equal(d.refund.kind, 'partial'); assert.equal(d.refund.amount, 300);
});

test('a -C twin refunds the advance paid on the original', () => {
  assert.equal(D.refundInfo(base({ paidEarlier: 400 }), { total: 600, financialStatus: 'PENDING' }).amount, 400);
});

test('the button shows in live stages only, and not once the courier has the parcel', () => {
  const o = { total: 1000, financialStatus: 'PAID' };
  for (const stage of ['confirm', 'pending', 'cancelq', 'partialq', 'dispatch']) assert.ok(D.refundable(base({ stage }), o), stage);
  for (const stage of ['dispatched', 'cancelled', 'refundq']) assert.equal(D.refundable(base({ stage }), o), null, stage);
  assert.equal(D.refundable(base({ stage: 'dispatch', dq: { step: 'handover', handover: { at: t0 } } }), o), null);
  assert.equal(D.refundable(base({ stage: 'dispatch', dq: { step: 'manifest' } }), o) != null, true);
  assert.throws(() => D.transition(base({ stage: 'dispatched' }), 'to_refundq', { note: 'abc' }, conf, who, o, t0), /courier/i);
});

test('two steps, in order: process refund, then inform the customer', () => {
  let d = go(base(), 'to_refundq', { note: 'refund please' });
  assert.throws(() => D.transition(d, 'refund_inform', {}, conf, who, { total: 1000 }, t0), /already/i); // cannot skip step 1
  assert.throws(() => D.transition(d, 'refund_process', { amount: 0 }, conf, who, { total: 1000 }, t0), /amount/i);
  assert.throws(() => D.transition(d, 'refund_process', { amount: 5000 }, conf, who, { total: 1000 }, t0), /more than/i);
  d = go(d, 'refund_process', { amount: 1000, ref: 'UTR123' }, { total: 1000 });
  assert.equal(d.stage, 'refundq'); assert.equal(d.refund.step, 'inform'); assert.equal(d.refund.ref, 'UTR123');
  assert.throws(() => D.transition(d, 'refund_process', { amount: 1000 }, conf, who, { total: 1000 }, t0), /already/i); // not twice
  d = go(d, 'refund_inform', { via: 'whatsapp' }, { total: 1000 });
  assert.equal(d.stage, 'cancelled'); assert.equal(d.cancel.refunded, true); assert.equal(d.cancel.reason, 'Refunded');
});

test('an order in the Refund queue cannot be confirmed or cancelled the ordinary way', () => {
  const d = go(base(), 'to_refundq', { note: 'refund please' });
  assert.throws(() => D.transition(d, 'confirm', {}, conf, who, { total: 1000 }, t0));
  assert.throws(() => D.transition(d, 'cancel', { reason: 'x' }, conf, who, { total: 1000 }, t0));
});
