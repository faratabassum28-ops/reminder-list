// Partial payment -> Shopify: records only the missing amount, writes the balance in the note, safe to repeat.
const test = require('node:test'); const assert = require('node:assert');
const Module = require('module');
const calls = [];
let state = { received: 0, outstanding: 1000, status: 'PENDING', note: '', cancelled: false };
const fakeClient = {
  isConfigured: () => true,
  getPayState: async () => ({ id: 'g', name: '#1', note: state.note, tags: [], cancelled: state.cancelled, currency: 'INR', status: state.status, total: 1000, received: state.received, outstanding: state.outstanding }),
  recordManualPayment: async (gid, amt) => { calls.push(['pay', amt]); state.received += amt; state.outstanding -= amt; state.status = 'PARTIALLY_PAID'; return { status: state.status, received: state.received, outstanding: state.outstanding }; },
  setOrderNote: async (gid, n) => { calls.push(['note', n]); state.note = n; },
};
const origLoad = Module._load;
Module._load = function (req, ...a) {
  if (/shopifyClient$/.test(req)) return fakeClient;
  if (/\.\.\/config$/.test(req)) return { shopify: { scopes: 'read_orders,write_orders' } };
  if (/\.\.\/models$/.test(req)) return { DeskOrder: {}, OrderFlow: {}, ShopifyOrder: { findOne: () => ({ select: () => ({ lean: async () => ({ shopifyId: 'gid://shopify/Order/1' }) }) }), updateOne: async () => ({}) } };
  return origLoad.call(this, req, ...a);
};
const P = require('../src/services/shopifyPartial');

test('records the paid amount and writes the balance', async () => {
  const r = await P.push(1, 400, 'Asha');
  assert.deepStrictEqual([r.paid, r.remaining, r.status], [400, 600, 'PARTIALLY_PAID']);
  assert.ok(calls.some((c) => c[0] === 'pay' && c[1] === 400));
  assert.match(state.note, /Rs 400 paid.*Rs 600 to collect/);
});
test('running it again does not pay twice', async () => {
  calls.length = 0;
  const r = await P.push(1, 400, 'Asha');
  assert.strictEqual(r.recorded, 0); assert.ok(!calls.some((c) => c[0] === 'pay'));
  assert.strictEqual(state.note.split('\n').filter((l) => l.startsWith(P.NOTE_MARK)).length, 1);
});
test('a bigger second payment only adds the difference', async () => {
  calls.length = 0;
  const r = await P.push(1, 700, 'Asha');
  assert.deepStrictEqual([r.recorded, r.paid, r.remaining], [300, 700, 300]);
});
test('cancelled orders are refused', async () => {
  state.cancelled = true;
  await assert.rejects(() => P.push(1, 100), /cancelled/);
});

test('store without Shopify Plus: falls back to the note, never throws', async () => {
  state = { received: 0, outstanding: 1000, status: 'PENDING', note: 'keep me', cancelled: false };
  const orig = fakeClient.recordManualPayment;
  fakeClient.recordManualPayment = async () => { throw new Error('Access denied for orderCreateManualPayment field. The API client must be installed on a Shopify Plus store to use the amount field.'); };
  const r = await P.push(1, 400, 'Asha');
  fakeClient.recordManualPayment = orig;
  assert.deepStrictEqual([r.mode, r.paid, r.remaining], ['note', 400, 600]);
  assert.match(state.note, /keep me/); assert.match(state.note, /Rs 400 paid.*Rs 600 to collect/);
});
