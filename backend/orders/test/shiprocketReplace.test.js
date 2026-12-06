// Partial payment, the Shiprocket way: "1300-C" is CREATED in Shiprocket for the balance and "1300" is CANCELLED there. Against a fake Shiprocket API.
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');

process.env.SHIPROCKET_EMAIL = 'api@example.com';
process.env.SHIPROCKET_PASSWORD = 'secret';
process.env.SHIPWAY_USERNAME = ''; process.env.SHIPWAY_LICENSE_KEY = '';
process.env.SHIPROCKET_PICKUP_LOCATION = 'work';
const orig = Module._load;
Module._load = function (req, ...r) { return req === 'dotenv' ? { config() {} } : orig.call(this, req, ...r); };

const rocket = require('../src/services/shiprocketClient');

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
let calls = [];
const fake = (handler) => { calls = []; global.fetch = async (url, opts = {}) => { const u = new URL(url); calls.push({ method: opts.method || 'GET', path: u.pathname.replace('/v1/external/', ''), search: u.searchParams.get('search'), body: opts.body ? JSON.parse(opts.body) : null }); return handler(u, opts); }; };
const writes = () => calls.filter((c) => c.method === 'POST' && c.path !== 'auth/login').map((c) => c.path);

const row = (o = {}) => ({ id: 9001, channel_order_id: '1300', status: 'NEW', payment_method: 'cod', total: 1000, shipments: [{ id: 55 }], ...o });
const detail = (o = {}) => ({ data: { id: 9001, channel_order_id: '1300', status: 'NEW', payment_method: 'cod', total: 1000, sub_total: 1000, total_discount: 0, shipping_charges: 0, giftwrap_charges: 0, transaction_charges: 0,
  products: [{ name: 'Test product', sku: 'TEST', quantity: 1, selling_price: 1000 }], billing_customer_name: 'Test Customer', billing_address: '1 Test Street', billing_city: 'Hyderabad', billing_pincode: '500001', billing_state: 'Telangana', billing_phone: '9999999999', billing_country: 'India', billing_email: 't@example.com',
  shipments: [{ id: 55, weight: 0.5, length: 10, breadth: 10, height: 10 }], ...o } });

// A fake account. `list` is what Shiprocket holds; the search answers with the rows whose channel id matches.
function shiprocket({ list = [row()], show = detail(), create = () => json({ order_id: 7777, shipment_id: 8888, status: 'NEW' }), cancel = () => json({ message: 'Order cancelled successfully.' }) } = {}) {
  return (u, opts) => {
    if (u.pathname.endsWith('/auth/login')) return json({ token: 'T' });
    if (u.pathname.endsWith('/orders/create/adhoc')) return create(JSON.parse(opts.body));
    if (u.pathname.endsWith('/orders/cancel')) return cancel(JSON.parse(opts.body));
    if (u.pathname.includes('/orders/show/')) return json(show);
    if (u.pathname.endsWith('/orders')) { const s = u.searchParams.get('search'); return json({ data: s ? list.filter((x) => String(x.channel_order_id) === s) : list }); }
    return json({ message: 'not found' }, 404);
  };
}
const go = (extra = {}) => rocket.replaceWithBalanceOrder(1300, 10001300, { orderTotal: 1000, paid: 400, phone: '9999999999', ...extra });
const setMode = (m) => { if (m) process.env.SHIPROCKET_PARTIAL_SYNC = m; else delete process.env.SHIPROCKET_PARTIAL_SYNC; rocket._reset(); };

test('off by default: nothing is sent to Shiprocket', async () => {
  setMode(null); fake(shiprocket());
  const r = await go();
  assert.equal(r.skipped, 'off');
  assert.equal(calls.length, 0);
});

test('dry run: works out the new order and its COD amount but creates and cancels nothing', async () => {
  setMode('dry'); fake(shiprocket());
  const r = await go();
  assert.equal(r.dry, true);
  assert.equal(r.twinName, '1300-C');
  assert.equal(r.create.order_id, '1300-C');
  assert.equal(r.create.total_discount, 400, 'the Rs 400 already paid goes into the discount');
  assert.equal(r.create.sub_total, 1000);
  assert.equal(r.newTotal, 600, 'COD amount = the balance');
  assert.equal(r.create.payment_method, 'COD');
  assert.equal(r.create.billing_customer_name, 'Test Customer');
  assert.equal(r.create.pickup_location, 'work');
  assert.match(r.create.comment, /Balance order of 1300.*400.*600/);
  assert.match(r.create.order_date, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  assert.deepEqual(writes(), [], 'a dry run never writes to Shiprocket');
});

test('live: creates 1300-C FIRST, then cancels 1300 with its Shiprocket id', async () => {
  setMode('live'); fake(shiprocket());
  const r = await go();
  assert.equal(r.ok, true); assert.equal(r.newOrderId, '7777'); assert.equal(r.cancelled, true); assert.equal(r.cod, 600);
  assert.deepEqual(writes(), ['orders/create/adhoc', 'orders/cancel'], 'create comes before cancel');
  const made = calls.find((c) => c.path === 'orders/create/adhoc').body;
  assert.equal(made.order_id, '1300-C'); assert.equal(made.sub_total - made.total_discount + made.shipping_charges + made.giftwrap_charges + made.transaction_charges, 600);
  assert.deepEqual(calls.find((c) => c.path === 'orders/cancel').body, { ids: [9001] }, 'cancels by Shiprocket\'s own order id');
});

test('a COD charge that Shiprocket counts but does not list is kept, so the amount is still exactly the balance', async () => {
  setMode('live'); fake(shiprocket({ list: [row({ total: 1050 })], show: detail({ total: 1050 }) })); // Rs 50 COD charge inside the total
  const r = await go({ orderTotal: 1050 });
  assert.equal(r.ok, true); assert.equal(r.cod, 650);
  const m = calls.find((c) => c.path === 'orders/create/adhoc').body;
  assert.equal(m.transaction_charges, 50);
  assert.equal(m.sub_total - m.total_discount + m.shipping_charges + m.giftwrap_charges + m.transaction_charges, 650);
});

test('Shiprocket refuses to create the order: the original is NOT cancelled', async () => {
  setMode('live'); fake(shiprocket({ create: () => json({ message: 'The order id has already been taken.', status_code: 422 }, 422) }));
  await assert.rejects(go(), /refused to create 1300-C.*already been taken.*1300 was not touched/);
  assert.deepEqual(writes(), ['orders/create/adhoc'], 'no cancel call at all');
});

test('created but the cancel failed: reported, so the team can cancel the original by hand', async () => {
  setMode('live'); fake(shiprocket({ cancel: () => json({ message: 'Cannot cancel this order' }, 400) }));
  const r = await go();
  assert.equal(r.ok, true); assert.equal(r.cancelled, false); assert.match(r.cancelError, /Cannot cancel/);
  assert.equal(r.newOrderId, '7777');
});

test('safe to repeat: when 1300-C already exists it is not created twice, and a missed cancel is finished', async () => {
  setMode('live'); fake(shiprocket({ list: [row(), row({ id: 7777, channel_order_id: '1300-C', total: 600 })] }));
  const r = await go();
  assert.equal(r.ok, true); assert.equal(r.unchanged, true); assert.equal(r.newOrderId, '7777'); assert.equal(r.cancelled, true);
  assert.deepEqual(writes(), ['orders/cancel'], 'no second create');
  // and when the original is already cancelled, nothing is sent at all
  fake(shiprocket({ list: [row({ status: 'CANCELED' }), row({ id: 7777, channel_order_id: '1300-C', total: 600 })] }));
  const again = await go();
  assert.equal(again.unchanged, true); assert.equal(again.cancelled, true); assert.deepEqual(writes(), []);
});

test('cases it will not automate: the team is told why and nothing is sent', async () => {
  setMode('live');
  fake(shiprocket({ list: [] }));
  assert.equal((await go()).skipped, 'not in Shiprocket yet');
  fake(shiprocket({ list: [row({ shipments: [{ id: 55, awb: 'SR123456' }] })] }));
  const awb = await go(); assert.equal(awb.skipped, 'AWB already made'); assert.equal(awb.manual, true);
  fake(shiprocket({ list: [row({ status: 'CANCELED' })] }));
  assert.match((await go()).skipped, /already cancelled in Shiprocket/);
  fake(shiprocket({ show: detail({ payment_method: 'prepaid' }), list: [row({ payment_method: 'prepaid' })] }));
  assert.match((await go()).skipped, /not COD/);
  assert.equal((await go({ paid: 1000 })).skipped, 'bad amounts', 'paying the whole amount is not a partial payment');
  assert.deepEqual(writes(), [], 'none of these sent anything');
});

test('if the amounts cannot be made to add up, nothing is created', async () => {
  // Shiprocket holds Rs 900 for items that add up to Rs 1000 (a discount it does not list). Making the COD exactly 600 is not possible from these numbers.
  setMode('live'); fake(shiprocket({ list: [row({ total: 900 })], show: detail({ total: 900, sub_total: 1000 }) }));
  await assert.rejects(go(), /would collect Rs 700 instead of Rs 600, so nothing was created/);
  assert.deepEqual(writes(), [], 'nothing was created and nothing was cancelled');
});
