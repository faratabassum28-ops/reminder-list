// The cancelled-orders sweep against plain fakes (no database): who is brought back, who is cancelled everywhere, who is left alone.
const test = require('node:test');
const assert = require('node:assert/strict');
const sweep = require('../src/services/recancelSweep');

const NOW = Date.now();
const mk = (orderId, risk, cancel = {}) => ({ orderId, rtoRisk: risk ? { level: risk } : null, cancel: { reason: 'Other', at: new Date(NOW - 864e5), byName: 'Asha', ...cancel } });
function fakes(orders, { shopifyCancelled = [], srCancelled = [], boom = {} } = {}) {
  const calls = { restore: [], cancel: [] };
  const chain = (rows) => { const q = { select: () => q, sort: () => q, limit: (n) => { rows = rows.slice(0, n); return q; }, lean: () => q, then: (res, rej) => Promise.resolve(rows).then(res, rej) }; return q; };
  return {
    calls,
    inject: {
      DeskOrder: { find: (f) => chain(orders.filter((o) => !f.orderId || f.orderId.$in.includes(o.orderId))) },
      ShopifyOrder: { findOne: ({ orderId }) => chain(shopifyCancelled.includes(orderId) ? { cancelledAt: new Date() } : null) },
      svc: {
        restoreToDispatch: async (id, who, note) => { if (boom[id]) throw new Error(boom[id]); calls.restore.push({ id, note }); },
        propagateCancel: async (id) => { calls.cancel.push(id); return { shiprocket: { state: 'cancelled' }, shopify: { state: 'cancelled' } }; },
      },
      SR: { isConfigured: () => true, getOrderShipment: async (id) => ({ found: true, response: { order: { status: srCancelled.includes(id) ? 'CANCELED' : 'NEW' } } }) },
    },
  };
}
const go = (f, opts = {}) => sweep.run({ live: true, sleepMs: 0, keepReasons: sweep.DEFAULT_KEEP_REASONS, ...opts }, f.inject);

test('low risk goes back to Dispatch, every other risk is cancelled in Shiprocket + Shopify', async () => {
  const f = fakes([mk(1, 'low'), mk(2, 'medium'), mk(3, 'high'), mk(4, null)]);
  const r = await go(f);
  assert.deepEqual(f.calls.restore.map((x) => x.id), [1]);
  assert.deepEqual(f.calls.cancel, [2, 3]); // #4 has no risk level yet: left alone, never cancelled in Shopify
  assert.deepEqual(r.tally, { back_to_dispatch: 1, stay_cancelled: 2, keep_unknown: 1 });
});

test('a dry run changes nothing', async () => {
  const f = fakes([mk(1, 'low'), mk(2, 'high')]);
  const r = await go(f, { live: false });
  assert.equal(f.calls.restore.length + f.calls.cancel.length, 0);
  assert.equal(r.live, false); assert.equal(r.total, 2);
});

test('low risk already cancelled in Shopify or Shiprocket is restored but flagged to re-create', async () => {
  const f = fakes([mk(1, 'low'), mk(2, 'low'), mk(3, 'low')], { shopifyCancelled: [1], srCancelled: [2] });
  const r = await go(f);
  assert.deepEqual(r.recreate, [1, 2]);
  assert.deepEqual(r.tally, { back_needs_recreate: 2, back_to_dispatch: 1 });
  assert.match(f.calls.restore[0].note, /re-create/); assert.doesNotMatch(f.calls.restore[2].note, /re-create/);
});

test('Shopify-side cancels and partial-payment originals are left alone', async () => {
  const f = fakes([mk(1, 'low', { byName: 'Shopify' }), mk(2, 'low', { replaced: true }), mk(3, 'high', { byName: 'Shopify' })]);
  const r = await go(f);
  assert.equal(f.calls.restore.length + f.calls.cancel.length, 0);
  assert.deepEqual(r.tally, { keep_special: 3 });
});

test('a low-risk order the customer turned down is cancelled everywhere, not brought back', async () => {
  const f = fakes([mk(1, 'low', { reason: 'Duplicate order' }), mk(2, 'low', { reason: 'Wrong number / fake order' }), mk(3, 'low', { reason: 'Other' })]);
  const r = await go(f);
  assert.deepEqual(f.calls.cancel, [1, 2]); assert.deepEqual(f.calls.restore.map((x) => x.id), [3]);
  assert.deepEqual(r.tally, { stay_cancelled_declined: 2, back_to_dispatch: 1 });
});

test('one failing order does not stop the rest, and is reported', async () => {
  const f = fakes([mk(1, 'low'), mk(2, 'low')], { boom: { 1: 'db down' } });
  const r = await go(f);
  assert.deepEqual(f.calls.restore.map((x) => x.id), [2]);
  assert.deepEqual(r.failed, [{ orderId: 1, error: 'db down' }]); assert.equal(r.tally.failed, 1);
});

test('only / limit narrow the run, and a second run at the same time is refused', async () => {
  const f = fakes([mk(1, 'low'), mk(2, 'low'), mk(3, 'low')]);
  assert.equal((await go(f, { only: [2] })).total, 1);
  assert.equal((await go(f, { limit: 2 })).total, 2);
  const slow = go(f); // started, not finished
  await assert.rejects(go(f), (e) => e.status === 409);
  await slow;
  assert.equal(sweep.isRunning(), false);
});

test('the Slack summary names the orders that still need re-creating', async () => {
  const f = fakes([mk(7, 'low'), mk(8, 'high')], { shopifyCancelled: [7] });
  const text = sweep.summaryText(await go(f));
  assert.match(text, /LIVE/); assert.match(text, /#7/); assert.match(text, /re-created in Shopify\/Shiprocket first: 1/);
});
