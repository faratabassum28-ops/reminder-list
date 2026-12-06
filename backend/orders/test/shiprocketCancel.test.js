// Auto-cancel in the desk -> cancel the same order in Shiprocket. Against a fake Shiprocket API.
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');

process.env.SHIPROCKET_EMAIL = 'api@example.com';
process.env.SHIPROCKET_PASSWORD = 'secret';
process.env.SHIPWAY_USERNAME = ''; process.env.SHIPWAY_LICENSE_KEY = '';
const orig = Module._load;
Module._load = function (req, ...r) { return req === 'dotenv' ? { config() {} } : orig.call(this, req, ...r); };

const rocket = require('../src/services/shiprocketClient');

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
let calls = [];
const fake = (handler) => { calls = []; global.fetch = async (url, opts = {}) => { const u = new URL(url); calls.push({ method: opts.method || 'GET', path: u.pathname.replace('/v1/external/', ''), body: opts.body ? JSON.parse(opts.body) : undefined }); return handler(u, opts); }; };
const cancels = () => calls.filter((c) => c.path === 'orders/cancel');
const row = (o = {}) => ({ id: 9001, channel_order_id: '1300', status: 'NEW', shipments: [{ id: 55 }], ...o });
function shiprocket({ list = [row()], cancel = () => json({ message: 'Order cancelled successfully.' }) } = {}) {
  return (u, opts) => {
    if (u.pathname.endsWith('/auth/login')) return json({ token: 'T' });
    if (u.pathname.endsWith('/orders/cancel')) return cancel(JSON.parse(opts.body));
    if (u.pathname.endsWith('/orders')) { const s = u.searchParams.get('search'); return json({ data: s ? list.filter((x) => String(x.channel_order_id) === s) : list }); }
    return json({ message: 'not found' }, 404);
  };
}
const fresh = () => rocket._reset();

test('cancels a NEW order using its Shiprocket id', async () => {
  fresh(); fake(shiprocket());
  const r = await rocket.cancelOrder(1300);
  assert.equal(r.cancelled, true);
  assert.equal(cancels().length, 1);
  assert.deepEqual(cancels()[0].body, { ids: [9001] });
});

test('already cancelled in Shiprocket: nothing is sent', async () => {
  fresh(); fake(shiprocket({ list: [row({ status: 'CANCELED' })] }));
  const r = await rocket.cancelOrder(1300);
  assert.equal(r.already, true);
  assert.equal(cancels().length, 0);
});

test('order not in Shiprocket: reported, nothing cancelled', async () => {
  fresh(); fake(shiprocket({ list: [row({ channel_order_id: '1301' })] }));
  const r = await rocket.cancelOrder(1300);
  assert.equal(r.notFound, true);
  assert.equal(cancels().length, 0);
});

test('already on its way (in transit): not cancelled, says why', async () => {
  fresh(); fake(shiprocket({ list: [row({ status: 'IN TRANSIT' })] }));
  const r = await rocket.cancelOrder(1300);
  assert.equal(r.moving, true);
  assert.equal(r.cancelled, false);
  assert.equal(cancels().length, 0);
});

test('Shiprocket refuses: the reason comes back and nothing throws', async () => {
  fresh(); fake(shiprocket({ cancel: () => json({ message: 'Order cannot be cancelled' }, 422) }));
  const r = await rocket.cancelOrder(1300);
  assert.equal(r.cancelled, false);
  assert.match(r.message, /cannot be cancelled/);
});

test('a "-C" replacement order is looked up by its channel name', async () => {
  fresh(); fake(shiprocket({ list: [row({ id: 9002, channel_order_id: '1300-C' })] }));
  const r = await rocket.cancelOrder(10001300);
  assert.equal(r.cancelled, true);
  assert.deepEqual(cancels()[0].body, { ids: [9002] });
});
