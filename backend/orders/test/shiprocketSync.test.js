// Shiprocket client + provider-aware sync, against a fake Shiprocket API and an in-memory stand-in for the database.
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
const fake = (handler) => { calls = []; global.fetch = async (url, opts = {}) => { const u = new URL(url); calls.push({ method: opts.method || 'GET', path: u.pathname.replace('/v1/external/', ''), search: u.search, body: opts.body ? JSON.parse(opts.body) : null, auth: opts.headers && opts.headers.Authorization }); return handler(u, opts); }; };

const ORDER = { id: 9001, channel_order_id: '2919', status: 'PICKUP SCHEDULED', shipments: [{ id: 55, awb: 'SR123456', courier: 'Delhivery Surface' }] };
const TRACK = { tracking_data: { shipment_status: 18, shipment_track: [{ current_status: 'In Transit', courier_name: 'Delhivery', awb_code: 'SR123456', destination: 'Jalandhar' }], shipment_track_activities: [{ date: '2026-10-20 09:00:00', 'sr-status-label': 'IN TRANSIT' }] } };
const api = (u) => {
  if (u.pathname.endsWith('/auth/login')) return json({ token: 'TOKEN-1' });
  if (u.pathname.endsWith('/orders')) return json({ data: [{ id: 1, channel_order_id: '29190' }, ORDER] }); // the search also returns a near-miss
  if (u.pathname.includes('/courier/track/awb/')) return json(TRACK);
  if (u.pathname.endsWith('/manifests/generate')) return json({ status: 1, manifest_url: 'https://x/manifests/5732701.pdf' });
  return json({ message: 'not found' }, 404);
};

test('shiprocket client: logs in once, sends the token, accepts only the exact channel order id', async () => {
  rocket._reset(); fake(api);
  const r = await rocket.getOrderShipment(2919);
  assert.equal(r.found, true);
  assert.equal(r.response.order.id, 9001); // not the near-miss 29190
  assert.equal(r.response.track.shipment_track[0].current_status, 'In Transit');
  await rocket.getOrderShipment('#2919');
  assert.equal(calls.filter((c) => c.path === 'auth/login').length, 1, 'one login serves every later call');
  assert.ok(calls.filter((c) => c.path !== 'auth/login').every((c) => c.auth === 'Bearer TOKEN-1'));
  assert.deepEqual(calls.find((c) => c.path === 'auth/login').body, { email: 'api@example.com', password: 'secret' });
});

test('shiprocket client: an order that is not in Shiprocket is "not found", not an error', async () => {
  rocket._reset(); fake((u) => (u.pathname.endsWith('/auth/login') ? json({ token: 'T' }) : json({ data: [] })));
  assert.equal((await rocket.getOrderShipment(1)).found, false);
});

test('shiprocket client: a bad login says to use an API user', async () => {
  rocket._reset(); fake(() => json({ message: 'Invalid email or password' }, 403));
  await assert.rejects(rocket.getOrderShipment(1), (e) => e.code === 'auth' && /API user/.test(e.message));
});

test('shiprocket client: the manifest call sends shipment ids as numbers and is never retried', async () => {
  rocket._reset(); fake((u) => (u.pathname.endsWith('/auth/login') ? json({ token: 'T' }) : json({}, 503)));
  await assert.rejects(rocket.createManifest({ shipmentIds: ['55', '56'] }), /busy/);
  assert.equal(calls.filter((c) => c.path === 'manifests/generate').length, 1);
  rocket._reset(); fake(api);
  const r = await rocket.createManifest({ shipmentIds: ['55', '56'] });
  assert.deepEqual(calls.find((c) => c.path === 'manifests/generate').body, { shipment_id: [55, 56] });
  assert.equal(r.data.manifest_url, 'https://x/manifests/5732701.pdf');
});

// ---- the sync: the order's own provider decides where it is looked up ----
function loadSync(desk) {
  const store = new Map();
  const model = {
    findOne: (q) => ({ lean: async () => (store.has(q.orderId) ? JSON.parse(JSON.stringify(store.get(q.orderId)), (k, v) => (k === 'at' || k === 'checkedAt' || k === 'statusAt' ? new Date(v) : v)) : null) }),
    updateOne: async (q, u) => { const cur = store.get(q.orderId) || { ...(u.$setOnInsert || {}) }; store.set(q.orderId, { ...cur, ...(u.$set || {}) }); },
  };
  const prev = Module._load;
  Module._load = function (req, ...r) { return /\/models$/.test(req) ? { ShipwayShipment: model, Order: {}, Setting: {}, DeskOrder: { findOne: () => ({ select: () => ({ lean: async () => desk }) }) } } : prev.call(this, req, ...r); };
  delete require.cache[require.resolve('../src/services/shipwaySync')];
  const sync = require('../src/services/shipwaySync');
  Module._load = prev;
  return { sync, store };
}

test('sync: an order marked Shiprocket is tracked in Shiprocket and saved with its provider and shipment id', async () => {
  rocket._reset(); fake(api);
  const { sync, store } = loadSync({ dq: { provider: { name: 'shiprocket' } } });
  const r = await sync.refreshOne(2919);
  assert.equal(r.found, true); assert.equal(r.changed, true);
  const d = store.get(2919);
  assert.equal(d.provider, 'shiprocket');
  assert.equal(d.shipmentId, '55');
  assert.equal(d.awb, 'SR123456');
  assert.equal(d.group, 'transit');
  assert.equal(d.final, false);
  assert.equal(d.history.length, 1);
  assert.ok(calls.every((c) => !/shipway/.test(c.path)), 'Shipway is never asked about a Shiprocket order');
});

test('sync: a status change is recorded; a later empty answer never wipes it', async () => {
  rocket._reset();
  let track = TRACK;
  fake((u) => (u.pathname.includes('/courier/track/awb/') ? json(track) : api(u)));
  const { sync, store } = loadSync({ dq: { provider: { name: 'shiprocket' } } });
  await sync.refreshOne(2919);
  track = { tracking_data: { shipment_status: 7, shipment_track: [{ current_status: 'Delivered', courier_name: 'Delhivery', awb_code: 'SR123456' }], shipment_track_activities: [{ date: '2026-10-21 12:00:00', 'sr-status-label': 'DELIVERED' }] } };
  const r = await sync.refreshOne(2919);
  assert.equal(r.changed, true);
  assert.deepEqual(store.get(2919).history.map((h) => h.code), ['INT', 'DEL']);
  assert.equal(store.get(2919).final, true);
  fake((u) => (u.pathname.endsWith('/auth/login') ? json({ token: 'T' }) : json({ data: [] })));
  rocket._reset();
  const k = await sync.refreshOne(2919);
  assert.equal(k.kept, true); assert.equal(store.get(2919).status, 'Delivered');
});

test('sync: Shiprocket in the shipping order but no AWB yet is "not found" with provider kept', async () => {
  rocket._reset();
  fake((u) => (u.pathname.endsWith('/orders') ? json({ data: [{ id: 5, channel_order_id: '3000', status: 'NEW', shipments: [] }] }) : api(u)));
  const { sync, store } = loadSync({ dq: { provider: { name: 'shiprocket' } } });
  const r = await sync.refreshOne(3000);
  assert.equal(r.found, false);
  assert.equal(store.get(3000).provider, 'shiprocket');
});

test('sync: a Shiprocket login problem is thrown so the run can stop that provider only', async () => {
  rocket._reset(); fake(() => json({ message: 'Invalid' }, 403));
  const { sync } = loadSync({ dq: { provider: { name: 'shiprocket' } } });
  await assert.rejects(sync.refreshOne(1), (e) => e.code === 'auth' && e.provider === 'shiprocket');
});

test('sync: a record left by the other service is not kept when this order is looked up in Shiprocket and is not there', async () => {
  rocket._reset();
  fake((u) => (u.pathname.endsWith('/auth/login') ? json({ token: 'T' }) : json({ data: [] })));
  const { sync, store } = loadSync({ dq: { provider: { name: 'shiprocket' } } });
  store.set(4000, { orderId: 4000, found: true, provider: 'shipway', status: 'Delivered', statusCode: 'DEL', awb: 'OLD-SHIPWAY-AWB' });
  const r = await sync.refreshOne(4000);
  assert.equal(r.found, false);
  assert.equal(store.get(4000).found, false);
  assert.equal(store.get(4000).provider, 'shiprocket');
});

test('client: when the search misses an order, it is found in the newest orders list', async () => {
  rocket._reset();
  fake((u) => {
    if (u.pathname.endsWith('/auth/login')) return json({ token: 'T' });
    if (u.pathname.endsWith('/orders')) return json({ data: u.searchParams.get('search') ? [] : [ORDER] }); // the search finds nothing; the plain list has it
    if (u.pathname.includes('/courier/track/awb/')) return json(TRACK);
    return json({}, 404);
  });
  const r = await rocket.getOrderShipment(2919);
  assert.equal(r.found, true);
  assert.equal(r.response.order.id, 9001);
  await rocket.getOrderShipment(2919);
  assert.equal(calls.filter((c) => c.path === 'orders' && !c.search.includes('search=')).length, 1, 'the newest-orders list is fetched once, then kept');
});

test('client: recentOrders is shown in a plain shape for the Settings test', async () => {
  rocket._reset(); fake(api);
  const list = (await rocket.recentOrders(10, { fresh: true })).map(rocket.simple);
  assert.deepEqual(list.find((x) => x.channelOrderId === '2919'), { channelOrderId: '2919', shiprocketId: '9001', status: 'PICKUP SCHEDULED', awb: 'SR123456', courier: 'Delhivery Surface', rtoFields: [] });
});

test('client: an old order is found by scanning deeper pages when the search does not match it', async () => {
  rocket._reset();
  const mk = (n) => ({ id: n, channel_order_id: String(n), status: 'NEW', shipments: [] });
  const page1 = Array.from({ length: 100 }, (_, i) => mk(3945 - i)); // 3945 .. 3846: a full first page that does not hold 2919
  const page2 = [ORDER, ...Array.from({ length: 20 }, (_, i) => mk(2800 - i))]; // 2919 is on page 2
  fake((u) => {
    if (u.pathname.endsWith('/auth/login')) return json({ token: 'T' });
    if (u.pathname.endsWith('/orders')) return json({ data: u.searchParams.get('search') ? [] : u.searchParams.get('page') === '2' ? page2 : page1 });
    if (u.pathname.includes('/courier/track/awb/')) return json(TRACK);
    return json({}, 404);
  });
  const r = await rocket.getOrderShipment(2919);
  assert.equal(r.found, true);
  assert.equal(r.response.order.id, 9001);
});

test('diagnoseOrder explains where an order was or was not found', async () => {
  rocket._reset(); fake(api);
  const ok = await rocket.diagnoseOrder('#2919');
  assert.equal(ok.search.exact, true); assert.equal(ok.order.awb, 'SR123456'); assert.equal(ok.hint, '');
  rocket._reset();
  fake((u) => (u.pathname.endsWith('/auth/login') ? json({ token: 'T' }) : json({ data: [{ id: 1, channel_order_id: '3000', status: 'NEW', shipments: [] }] })));
  const miss = await rocket.diagnoseOrder('2509');
  assert.equal(miss.order, null); assert.match(miss.hint, /not in Shiprocket|older than that/);
  rocket._reset();
  fake((u) => (u.pathname.endsWith('/auth/login') ? json({ token: 'T' }) : json({ data: [{ id: 5, channel_order_id: '2509', status: 'NEW', shipments: [] }] })));
  const noAwb = await rocket.diagnoseOrder('2509');
  assert.equal(noAwb.order.awb, ''); assert.match(noAwb.hint, /no AWB yet/);
});

// ---- in-transit orders keep updating even when the order search can no longer find them ----
test('sync: a tracked Shiprocket order is followed by its AWB, keeping the shipment id, even if the order search finds nothing', async () => {
  rocket._reset();
  let track = TRACK;
  fake((u) => (u.pathname.includes('/courier/track/awb/') ? json(track) : api(u)));
  const { sync, store } = loadSync({ dq: { provider: { name: 'shiprocket' } } });
  await sync.refreshOne(2919);
  assert.equal(store.get(2919).shipmentId, '55');
  track = { tracking_data: { shipment_status: 17, shipment_track: [{ current_status: 'Out For Delivery', courier_name: 'Delhivery', awb_code: 'SR123456' }], shipment_track_activities: [{ date: '2026-10-21 09:00:00', 'sr-status-label': 'OUT FOR DELIVERY' }] } };
  rocket._reset();
  fake((u) => (u.pathname.endsWith('/auth/login') ? json({ token: 'T' }) : u.pathname.includes('/courier/track/awb/') ? json(track) : json({ data: [] }))); // search and list are empty now
  const r = await sync.refreshOne(2919);
  assert.equal(r.found, true); assert.equal(r.changed, true);
  assert.equal(store.get(2919).statusCode, 'OOD');
  assert.equal(store.get(2919).shipmentId, '55', 'order details from the first lookup are kept');
  assert.ok(!calls.some((c) => c.path === 'orders'), 'no order search was needed');
});

// ------------------------------------------------------------ assigning a courier when Shiprocket has the order but no AWB (status NEW)
const NEW_ORDER = (shipments, status = 'NEW') => ({ id: 5, channel_order_id: '3327', status, shipments });
const assignApi = (order, assign) => (u) => {
  if (u.pathname.endsWith('/auth/login')) return json({ token: 'T' });
  if (u.pathname.endsWith('/orders')) return json({ data: [order] });
  if (u.pathname.endsWith('/courier/assign/awb')) return assign();
  return json({ message: 'not found' }, 404);
};

test('assignAwb: a NEW order with a shipment id gets a courier and the new AWB comes back', async () => {
  rocket._reset();
  fake(assignApi(NEW_ORDER([{ id: 77, awb: '' }]), () => json({ awb_assign_status: 1, response: { data: { awb_code: 'SR9988', courier_name: 'Xpressbees' } } })));
  const r = await rocket.assignAwb('#3327');
  assert.deepEqual([r.assigned, r.awb, r.courier, !!r.already], [true, 'SR9988', 'Xpressbees', false]);
  const post = calls.find((c) => c.path === 'courier/assign/awb');
  assert.equal(post.method, 'POST'); assert.deepEqual(post.body, { shipment_id: 77 }); // no courier_id: Shiprocket picks by the account's rules
});

test('assignAwb: an order that already has an AWB is left alone (no second courier is booked)', async () => {
  rocket._reset();
  fake(assignApi(NEW_ORDER([{ id: 77, awb: 'SR1', courier: 'Delhivery' }], 'READY TO SHIP'), () => json({}, 500)));
  const r = await rocket.assignAwb(3327);
  assert.deepEqual([r.assigned, r.already, r.awb], [true, true, 'SR1']);
  assert.equal(calls.some((c) => c.path === 'courier/assign/awb'), false);
});

test('assignAwb: Shiprocket refusing (wallet, weight...) is reported in words and nothing else happens', async () => {
  rocket._reset();
  fake(assignApi(NEW_ORDER([{ id: 77 }]), () => json({ awb_assign_status: 0, response: { data: { awb_assign_error: 'Insufficient wallet balance' } } })));
  const r = await rocket.assignAwb(3327);
  assert.equal(r.assigned, false);
  assert.match(r.message, /Insufficient wallet balance/);
  assert.match(r.message, /wallet balance in Shiprocket/);
});

test('assignAwb: no shipment yet, or a cancelled order, never calls the assign endpoint', async () => {
  rocket._reset();
  fake(assignApi(NEW_ORDER([]), () => json({}, 500)));
  let r = await rocket.assignAwb(3327);
  assert.equal(r.assigned, false); assert.match(r.message, /Ship Now/);
  rocket._reset();
  fake(assignApi(NEW_ORDER([{ id: 77 }], 'CANCELED'), () => json({}, 500)));
  r = await rocket.assignAwb(3327);
  assert.equal(r.assigned, false); assert.match(r.message, /CANCELLED/);
  assert.equal(calls.some((c) => c.path === 'courier/assign/awb'), false);
});

test('assignAwb: a double tap books one courier, not two', async () => {
  rocket._reset();
  fake(assignApi(NEW_ORDER([{ id: 77 }]), () => json({ response: { data: { awb_code: 'SR5', courier_name: 'Delhivery' } } })));
  const [a, b] = await Promise.all([rocket.assignAwb(3327), rocket.assignAwb(3327)]);
  assert.equal(a.awb, 'SR5'); assert.equal(b.awb, 'SR5');
  assert.equal(calls.filter((c) => c.path === 'courier/assign/awb').length, 1);
});

test('assignAwb: the reason is found wherever Shiprocket puts it, and an unreadable answer is shown in full', async () => {
  rocket._reset();
  fake(assignApi(NEW_ORDER([{ id: 77 }]), () => json({ awb_assign_status: 0, response: { data: { cash_pickups_count: 0, package_count: 1, prepaid_count: 0, pickups_count: 0, replacement_count: 0, cash_pickups: 0, courier_error_message: 'Pickup location not verified' } } })));
  let r = await rocket.assignAwb(3327);
  assert.match(r.message, /Pickup location not verified/);
  rocket._reset();
  fake(assignApi(NEW_ORDER([{ id: 77 }]), () => json({ awb_assign_status: 0, response: { data: { cash_pickups_count: 0, package_count: 1, prepaid_count: 0, pickups_count: 0, replacement_count: 0, cash_pickups: 0, weird_flag: 'X-9' } } })));
  r = await rocket.assignAwb(3327);
  assert.match(r.message, /weird_flag/); // nothing sounded like an error, so the whole answer is shown, not cut at 160 characters
});

const DELHIVERY_REFUSAL = { awb_assign_status: 0, response: { data: { cash_pickups_count: 0, package_count: 1, packages: [{ waybill: '', payment: 'COD', status: 'Fail', remarks: ['Shipment restricted based on historical delivery outcomes.'] }], success: false, rmk: 'An internal Error has occurred' } } };
const COURIERS = { data: { recommended_courier_company_id: 10, available_courier_companies: [
  { courier_company_id: 30, courier_name: 'Ecom Express', rate: 90 },
  { courier_company_id: 20, courier_name: 'Xpressbees', rate: 70 },
  { courier_company_id: 10, courier_name: 'Delhivery Surface', rate: 80 },
] } };

test('assignAwb: when the first courier refuses the parcel, the next serviceable courier is tried and the first that works wins', async () => {
  rocket._reset();
  fake((u, opts) => {
    if (u.pathname.endsWith('/auth/login')) return json({ token: 'T' });
    if (u.pathname.endsWith('/orders')) return json({ data: [NEW_ORDER([{ id: 77 }])] });
    if (u.pathname.includes('/courier/serviceability')) return json(COURIERS);
    const b = JSON.parse(opts.body);
    if (!b.courier_id || b.courier_id === 10) return json(DELHIVERY_REFUSAL);          // Shiprocket's own pick (and Delhivery by id) is refused
    if (b.courier_id === 20) return json({ awb_assign_status: 1, response: { data: { awb_code: 'XB1', courier_name: 'Xpressbees' } } });
    return json({}, 500);
  });
  const r = await rocket.assignAwb(3327);
  assert.deepEqual([r.assigned, r.awb, r.courier], [true, 'XB1', 'Xpressbees']);
  const ids = calls.filter((c) => c.path === 'courier/assign/awb').map((c) => c.body.courier_id);
  assert.deepEqual(ids, [undefined, 10, 20]); // auto pick, then recommended (refused again), then cheapest of the rest; Ecom Express is never booked
  assert.equal(calls.find((c) => c.path.startsWith('courier/serviceability')).search, '?order_id=5');
});

test('assignAwb: every courier refusing gives one message naming each courier and the real reason', async () => {
  rocket._reset();
  fake((u) => {
    if (u.pathname.endsWith('/auth/login')) return json({ token: 'T' });
    if (u.pathname.endsWith('/orders')) return json({ data: [NEW_ORDER([{ id: 77 }])] });
    if (u.pathname.includes('/courier/serviceability')) return json(COURIERS);
    return json(DELHIVERY_REFUSAL);
  });
  const r = await rocket.assignAwb(3327);
  assert.equal(r.assigned, false);
  assert.match(r.message, /restricted based on historical delivery outcomes/);
  assert.match(r.message, /Xpressbees/); assert.match(r.message, /Ecom Express/);
});
