// The sender, with a fake database and a fake Meta.
const test = require('node:test');
const assert = require('node:assert');
const cfg = require('../src/config');

// Stand-in models, put in place BEFORE the sender is loaded: the real ones open a connection to the database in .env,
// which this test must never touch (and which would keep the test from ever exiting).
const models = { ShipwayShipment: {}, ShopifyOrder: {}, MetaCapiLog: {}, Setting: {} };
const modelsPath = require.resolve('../src/models');
require.cache[modelsPath] = { id: modelsPath, filename: modelsPath, loaded: true, exports: models };
const S = require('../src/services/metaCapiSync');

const chain = (rows) => ({ select() { return this; }, sort() { return this; }, lean: async () => rows });
const hourAgo = () => new Date(Date.now() - 3600 * 1000);
const ids = [1, 2, 3];
const sent = new Set();
models.ShipwayShipment.find = () => chain(ids.map((orderId) => ({ orderId, statusAt: hourAgo() })));
models.ShopifyOrder.find = () => chain(ids.map((orderId) => ({ orderId, total: 500, currency: 'INR', customer: { phone: `987654321${orderId}` }, address: {} })));
models.MetaCapiLog.find = () => chain([...sent].map((orderId) => ({ orderId })));
models.MetaCapiLog.bulkWrite = async (ops) => { ops.forEach((o) => sent.add(o.updateOne.filter.orderId)); };
models.Setting.findOneAndUpdate = async () => ({});
Object.assign(cfg.meta, { pixelId: '123', accessToken: 'secret', eventName: 'OrderDelivered' });

const calls = [];
const fakeMeta = (bad) => async (url, init) => {
  const body = JSON.parse(init.body); calls.push({ url, body });
  if (body.data.some((e) => bad.includes(e.custom_data.order_id))) return { ok: false, status: 400, json: async () => ({ error: { message: 'Invalid parameter', code: 100 } }) };
  return { ok: true, status: 200, json: async () => ({ events_received: body.data.length }) };
};

test('one refused order does not block the others, and nothing is sent twice', async () => {
  global.fetch = fakeMeta(['2']);
  const first = await S.run();
  assert.equal(first.sent, 2); assert.equal(first.failed, 1);
  assert.deepEqual([...sent].sort(), [1, 3]);
  assert.ok(!calls[0].url.includes('secret'));
  assert.ok(!('test_event_code' in calls[0].body));
  global.fetch = fakeMeta([]);
  assert.equal((await S.run()).sent, 1);
  assert.equal((await S.run()).sent, 0);
});

test('a test send carries the test code and marks nothing as sent', async () => {
  sent.clear(); calls.length = 0; global.fetch = fakeMeta([]);
  await S.test('TEST1');
  assert.equal(calls[0].body.test_event_code, 'TEST1');
  assert.equal(sent.size, 0);
});

test('a bad token marks nothing as sent', async () => {
  sent.clear();
  global.fetch = async () => ({ ok: false, status: 400, json: async () => ({ error: { message: 'Invalid OAuth access token', code: 190 } }) });
  await assert.rejects(S.run(), /OAuth/);
  assert.equal(sent.size, 0);
});
