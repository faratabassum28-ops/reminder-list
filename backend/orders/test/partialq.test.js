const test = require('node:test');
const assert = require('node:assert/strict');
const D = require('../src/lib/desk');
const { rtoRiskOf, diagnose } = require('../src/lib/rtoRisk');

const who = { id: 'u1', name: 'Dolly' };
const cfg = D.DEFAULT_CONFIG;
const apply = (d, t) => ({ ...d, ...t.set });
const conf = (extra = {}) => ({ orderId: 3001, stage: 'confirm', fuNo: 2, dueAt: null, log: [], ...extra });

test('Send to Partial Pay Queue moves a confirm-queue order to follow-up 1 of the new queue', () => {
  const t = D.transition(conf(), 'to_partialq', { note: 'will pay 200 tomorrow' }, cfg, who, {});
  const d = apply(conf(), t);
  assert.equal(d.stage, 'partialq'); assert.equal(d.fuNo, 1); assert.equal(d.dueAt, null);
  assert.equal(d.partialQueue.fromFu, 'FU2'); assert.equal(d.partialQueue.note, 'will pay 200 tomorrow');
  assert.match(t.entries[0].label, /Partial-pay queue/);
});
test('it also works from Pending orders, but not from dispatch or cancelled', () => {
  assert.equal(apply(conf({ stage: 'pending', fuNo: 3 }), D.transition(conf({ stage: 'pending', fuNo: 3 }), 'to_partialq', {}, cfg, who, {})).stage, 'partialq');
  for (const stage of ['dispatch', 'cancelled', 'dispatched']) assert.throws(() => D.transition(conf({ stage }), 'to_partialq', {}, cfg, who, {}), (e) => e.status === 409);
});
test('follow-ups 1 and 2 move to the next follow-up; the 3rd confirms automatically', () => {
  let d = apply(conf(), D.transition(conf(), 'to_partialq', {}, cfg, who, {}));
  let t = D.transition(d, 'ppq_followup', { note: 'said tomorrow' }, cfg, who, {}); d = apply(d, t);
  assert.equal(d.stage, 'partialq'); assert.equal(d.fuNo, 2); assert.equal(d.partialQueue.calls, 1);
  t = D.transition(d, 'ppq_followup', {}, cfg, who, {}); d = apply(d, t);
  assert.equal(d.stage, 'partialq'); assert.equal(d.fuNo, 3);
  t = D.transition(d, 'ppq_followup', {}, cfg, who, {}); d = apply(d, t);
  assert.equal(d.stage, 'dispatch'); assert.equal(d.confirmedBy, 'System'); assert.equal(d.confirmedVia, 'partialq_auto');
  assert.equal(d.partialQueue.calls, 3); assert.equal(d.partialQueue.autoConfirmed, true);
  assert.equal(t.entries.length, 2); assert.equal(t.entries[1].action, 'confirm'); assert.match(t.entries[1].label, /automatically/);
});
test('a follow-up is only for orders in the Partial-pay queue', () => {
  assert.throws(() => D.transition(conf(), 'ppq_followup', {}, cfg, who, {}), (e) => e.status === 409);
});
test('from the Partial-pay queue a person can still confirm, take a partial payment or cancel', () => {
  const pq = conf({ stage: 'partialq', fuNo: 2, partialQueue: { calls: 1 } });
  assert.equal(apply(pq, D.transition(pq, 'confirm', {}, cfg, who, {})).stage, 'dispatch');
  assert.equal(apply(pq, D.transition(pq, 'cancel', { reason: 'Customer not interested' }, cfg, who, {})).stage, 'cancelled');
  const p = apply(pq, D.transition(pq, 'partial_paid', { amount: 200, screenshotId: 's1' }, cfg, who, { total: 879 }));
  assert.equal(p.stage, 'dispatch'); assert.equal(p.partial.amount, 200);
  assert.throws(() => D.transition(pq, 'dnp', { whatsappShared: true }, cfg, who, {}), (e) => e.status === 409);
});
test('Confirmed via Team WhatsApp confirms the order and records how', () => {
  const t = D.transition(conf(), 'confirm', { via: 'team_whatsapp' }, cfg, who, {});
  assert.equal(apply(conf(), t).stage, 'dispatch'); assert.equal(t.set.confirmedVia, 'team_whatsapp');
  assert.equal(t.entries[0].via, 'team_whatsapp'); assert.match(t.entries[0].label, /Team WhatsApp/);
  assert.equal(D.transition(conf(), 'confirm', {}, cfg, who, {}).set.confirmedVia, '');
});
test('status label for the new stage', () => { assert.equal(D.statusLabel({ stage: 'partialq', fuNo: 2 }, {}), 'Partial-pay queue · FU2'); });

// ---------------------------------------------------------------- RTO risk tags
test('RTO risk is read from whatever field Shiprocket names it, high and low only matter', () => {
  assert.equal(rtoRiskOf({ id: 1, rto_risk: 'High' }).level, 'high');
  assert.equal(rtoRiskOf({ id: 1, rto_risk: 'Low Risk' }).level, 'low');
  assert.equal(rtoRiskOf({ others: { rto_prediction: 'HIGH RTO' } }).level, 'high');
  assert.equal(rtoRiskOf({ shipments: [{ rto_risk_level: 'low' }] }).level, 'low');
  assert.equal(rtoRiskOf({ rto_risk: 'Medium' }).level, 'medium');
});
test('fields that only mention RTO (charges, awb, delivered date) never become a risk tag', () => {
  assert.equal(rtoRiskOf({ rto_charges: 'high', rto_awb: 'LOW123', rto_delivered_date: '2026-01-01', status: 'RTO INITIATED' }), null);
  assert.equal(rtoRiskOf({ id: 1, status: 'NEW' }), null);
  assert.equal(rtoRiskOf(null), null);
});
test('diagnose lists the RTO-looking fields so a wrong guess can be corrected', () => {
  assert.deepEqual(diagnose({ rto_score: 'high', foo: 1 }).map((x) => x.field), ['rto_score']);
});
