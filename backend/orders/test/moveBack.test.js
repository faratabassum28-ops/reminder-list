const test = require('node:test'); const assert = require('node:assert/strict');
const MB = require('../src/lib/moveBack');
test('today starts at India midnight', () => assert.equal(MB.todayStartIST(new Date('2026-12-06T07:20:00Z')).toISOString(), '2026-12-05T18:30:00.000Z'));
test('just after midnight India time still counts as the new day', () => assert.equal(MB.todayStartIST(new Date('2026-12-05T19:00:00Z')).toISOString(), '2026-12-05T18:30:00.000Z'));
test('query: handed-over orders only with the flag', () => {
  assert.deepEqual(MB.queryFor(new Date(), {})['dq.step'].$in, ['manifest', 'packed']); assert.ok(MB.queryFor(new Date(), { includeHandover: true })['dq.step'].$in.includes('handover'));
});
test('plan: back to Generate label, AWB / manifest / check cleared, provider kept, log entry written, before kept for undo', () => {
  const doc = { orderId: 1874, stage: 'dispatch', rev: 3, dq: { step: 'packed', provider: { name: 'shiprocket' }, awb: { awb: 'A1', courier: 'Delhivery' }, manifest: { id: 'M1' }, shipCheck: { state: 'ok' }, slip: { at: new Date() }, packed: { awb: 'A1' } } };
  const p = MB.planOne(doc, { now: new Date('2026-12-06T07:00:00Z') });
  assert.equal(p.from, 'packed'); assert.equal(p.awb, 'A1'); assert.equal(p.set.dq.step, 'slip'); assert.equal(p.set.dq.awb, null); assert.equal(p.set.dq.manifest, null); assert.equal(p.set.dq.shipCheck, null);
  assert.equal(p.set.dq.provider.name, 'shiprocket'); assert.equal(p.entries[0].action, 'moved_back'); assert.equal(p.before.awb.awb, 'A1'); assert.equal(doc.dq.step, 'packed');
});
test('an order already at Generate label cannot be moved (error, not silent)', () => assert.throws(() => MB.planOne({ orderId: 1, stage: 'dispatch', dq: { step: 'slip' } }), /./));
