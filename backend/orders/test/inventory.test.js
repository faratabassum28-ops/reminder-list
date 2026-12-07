// Inventory: where every unit is (on the way, delivered, coming back, back fine / damaged / wrong), per product, from opening stock 100.
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');
const I = require('../src/lib/inventory');

// ------------------------------------------------------------ pure rules
const ship = (group, extra = {}) => ({ found: true, group, awb: 'AWB1', statusCode: '', ...extra });
const rec = (result) => ({ received: { at: new Date('2026-12-01'), result } });

test('no AWB -> nothing has left: the order is "no_awb", whatever the courier says', () => {
  assert.equal(I.bucketOf({ ship: ship('transit', { awb: '' }), awb: '' }), 'no_awb');
  assert.equal(I.bucketOf({ ship: null, desk: { stage: 'dispatch' }, awb: '' }), 'no_awb');
});

test('with an AWB: transit / NDR / booked are on the way, DEL is delivered, lost and cancelled are on their own', () => {
  for (const g of ['transit', 'ndr', 'other']) assert.equal(I.bucketOf({ ship: ship(g), awb: 'A' }), 'outbound');
  assert.equal(I.bucketOf({ ship: ship('delivered'), awb: 'A' }), 'delivered');
  assert.equal(I.bucketOf({ ship: ship('lost'), awb: 'A' }), 'lost');
  assert.equal(I.bucketOf({ ship: ship('cancelled'), awb: 'A' }), 'cancelled');
  assert.equal(I.bucketOf({ ship: null, desk: { stage: 'dispatched' }, awb: 'A' }), 'outbound'); // handed over, courier not reporting yet
  assert.equal(I.bucketOf({ ship: null, desk: null, awb: 'A' }), 'no_awb'); // an AWB from nowhere dispatchable is not counted as stock movement
});

test('RTO: on the way back -> reached us -> checked in as fine / damaged / wrong', () => {
  assert.equal(I.bucketOf({ ship: ship('rto', { statusCode: 'RTO' }), awb: 'A' }), 'rto_back');
  assert.equal(I.bucketOf({ ship: ship('rto', { statusCode: 'RTD' }), awb: 'A' }), 'rto_origin');
  assert.equal(I.bucketOf({ ship: ship('rto', { statusCode: 'RTD' }), rto: rec('fine'), awb: 'A' }), 'rto_fine');
  assert.equal(I.bucketOf({ ship: ship('rto', { statusCode: 'RTD' }), rto: rec('damaged'), awb: 'A' }), 'rto_damaged');
  assert.equal(I.bucketOf({ ship: ship('rto', { statusCode: 'RTO' }), rto: rec('wrong'), awb: 'A' }), 'rto_wrong');
  // ticked "received" on the old RTO page without a result: still to be verified
  assert.equal(I.bucketOf({ ship: ship('rto'), rto: rec(''), awb: 'A' }), 'rto_check');
  assert.equal(I.bucketOf({ ship: ship('rto'), rto: rec(undefined), awb: 'A' }), 'rto_check');
  // removing the tick puts it back on its way
  assert.equal(I.bucketOf({ ship: ship('rto', { statusCode: 'RTO' }), rto: { received: { at: null, result: '' } }, awb: 'A' }), 'rto_back');
});

test('AWB is found wherever it lives, cleaned and upper-cased', () => {
  assert.equal(I.awbOf({ ship: { awb: ' ab 12 ' } }), 'AB12');
  assert.equal(I.awbOf({ desk: { dq: { packed: { awb: 'x9' } } } }), 'X9');
  assert.equal(I.awbOf({ desk: { dq: { awb: { awb: 'y1' } } } }), 'Y1');
  assert.equal(I.awbOf({ desk: { dispatch: { awb: 'z' } } }), 'Z');
  assert.equal(I.awbOf({ shop: { tracking: [{ number: 'T5' }] } }), 'T5');
  assert.equal(I.awbOf({ ship: { awb: '' } }), '');
  assert.equal(I.awbOf(), '');
});

test('items: Shopify items by title (quantities add), same product typed differently is one product, sheet text is the fallback', () => {
  const a = I.itemsOf({ items: [{ title: 'Tarot  Deck', quantity: 2 }, { title: 'tarot deck', quantity: 1 }, { title: 'Candle', quantity: 1 }] });
  assert.deepEqual(a.map((x) => [x.key, x.qty]), [['tarot deck', 3], ['candle', 1]]);
  assert.deepEqual(I.itemsOf(null, 'Rose Quartz x2, Crystal Ball').map((x) => [x.name, x.qty]), [['Rose Quartz', 2], ['Crystal Ball', 1]]);
  assert.deepEqual(I.itemsOf(null, '').map((x) => x.name), ['Unknown product']); // units are still counted
  assert.deepEqual(I.itemsOf({ items: [{ title: 'Deck', quantity: 0 }] }).map((x) => x.qty), [1]);
});

test('variants: grouped per product by default, per variant on request ("Default Title" is no variant)', () => {
  const shop = { items: [{ title: 'Deck', variantTitle: 'Hindi', quantity: 1 }, { title: 'Deck', variantTitle: 'English', quantity: 1 }, { title: 'Pen', variantTitle: 'Default Title', quantity: 1 }] };
  assert.deepEqual(I.itemsOf(shop).map((x) => [x.key, x.qty]), [['deck', 2], ['pen', 1]]);
  assert.deepEqual(I.itemsOf(shop, '', 'variant').map((x) => x.key), ['deck - hindi', 'deck - english', 'pen']);
});

test('summarise: opening 100, units move out, fine returns come back, damaged / wrong stay out of the shelf', () => {
  const it = (qty = 1) => [{ key: 'deck', name: 'Deck', qty }];
  const rows = [
    ...Array.from({ length: 10 }, () => ({ bucket: 'delivered', items: it() })),
    { bucket: 'outbound', items: it(3) },
    { bucket: 'rto_back', items: it(2) },
    { bucket: 'rto_origin', items: it() },
    { bucket: 'rto_fine', items: it(4) },
    { bucket: 'rto_damaged', items: it() },
    { bucket: 'rto_wrong', items: it() },
    { bucket: 'lost', items: it() },
    { bucket: 'cancelled', items: it(5) }, // never left
    { bucket: 'no_awb', items: it(7) }, // not shipped yet
  ];
  const { products, total } = I.summarise(rows, { defaultInitial: 100, initial: {} });
  const p = products[0];
  assert.equal(p.initial, 100);
  assert.equal(p.delivered, 10); assert.equal(p.outbound, 3); assert.equal(p.rto_back, 2); assert.equal(p.rto_fine, 4);
  // left the shelf: 10 + 3 + 2 + 1 + 1 + 1 + 1 (fine returns are back, cancelled and no-AWB never left)
  assert.equal(p.available, 100 - (10 + 3 + 2 + 1 + 1 + 1 + 1));
  assert.equal(p.comingBack, 3); assert.equal(p.projected, p.available + 3);
  assert.equal(p.notSellable, 2);
  assert.equal(p.shipped, 10 + 3 + 2 + 1 + 4 + 1 + 1 + 1);
  assert.equal(p.rtoTotal, 3 + 4 + 2);
  assert.equal(p.cancelled, 5); assert.equal(p.no_awb, 7);
  assert.equal(total.available, p.available); assert.equal(total.initial, 100);
});

test('summarise: identity - opening stock = available + everything that left (nothing is lost or double counted)', () => {
  const buckets = I.BUCKETS.filter((b) => b !== 'no_awb' && b !== 'cancelled');
  const rows = buckets.map((b, i) => ({ bucket: b, items: [{ key: 'a', name: 'A', qty: i + 1 }] }));
  const p = I.summarise(rows, { defaultInitial: 200 }).products[0];
  const left = p.outbound + p.delivered + p.rto_back + p.rto_origin + p.rto_check + p.rto_damaged + p.rto_wrong + p.lost;
  assert.equal(p.initial, p.available + left);
});

test('summarise: per-product opening stock overrides the default; a product with stock but no sales still shows; health flags', () => {
  const conf = { defaultInitial: 100, initial: { deck: { name: 'Deck', qty: 20 }, candle: { name: 'Candle', qty: 50 } } };
  const rows = [{ bucket: 'delivered', items: [{ key: 'deck', name: 'Deck', qty: 18 }] }, { bucket: 'delivered', items: [{ key: 'pen', name: 'Pen', qty: 120 }] }];
  const { products } = I.summarise(rows, conf, { extraProducts: [{ key: 'candle', name: 'Candle' }] });
  const by = Object.fromEntries(products.map((p) => [p.key, p]));
  assert.equal(by.deck.initial, 20); assert.equal(by.deck.custom, true); assert.equal(by.deck.available, 2); assert.equal(by.deck.health, 'low');
  assert.equal(by.candle.available, 50); assert.equal(by.candle.health, 'ok'); assert.equal(by.candle.shipped, 0);
  assert.equal(by.pen.initial, 100); assert.equal(by.pen.custom, false); assert.equal(by.pen.available, -20); assert.equal(by.pen.health, 'oversold');
  assert.deepEqual(products.map((p) => p.name), ['Candle', 'Deck', 'Pen']);
});

test('summarise: delivered / RTO percentages use closed shipments only, and are null with nothing closed', () => {
  const it = (qty) => [{ key: 'a', name: 'A', qty }];
  const p = I.summarise([{ bucket: 'delivered', items: it(3) }, { bucket: 'rto_fine', items: it(1) }, { bucket: 'outbound', items: it(50) }], {}).products[0];
  assert.equal(p.deliveredPct, 75); assert.equal(p.rtoPct, 25);
  const q = I.summarise([{ bucket: 'outbound', items: it(5) }], {}).products[0];
  assert.equal(q.deliveredPct, null); assert.equal(q.rtoPct, null);
});

test('config: whole numbers only, empty goes back to the default, bad input is refused with a plain message', () => {
  let c = I.normaliseConfig({ defaultInitial: 150, initial: { 'Tarot Deck': 40 } }, {});
  assert.equal(c.defaultInitial, 150); assert.deepEqual(c.initial['tarot deck'], { name: 'Tarot Deck', qty: 40 });
  c = I.normaliseConfig({ initial: { 'tarot deck': '' } }, c);
  assert.deepEqual(c.initial, {});
  assert.throws(() => I.normaliseConfig({ defaultInitial: -1 }, {}), /whole number/);
  assert.throws(() => I.normaliseConfig({ defaultInitial: 2.5 }, {}), /whole number/);
  assert.throws(() => I.normaliseConfig({ initial: { x: 'abc' } }, {}), /whole number/);
  assert.equal(I.normaliseConfig({}, {}).defaultInitial, 100);
});

test('dailySeries: last N days ending today, zero-filled, no-AWB and cancelled left out', () => {
  const rows = [
    { at: '2026-12-06', bucket: 'delivered', items: [{ qty: 2 }] }, { at: '2026-12-06', bucket: 'rto_fine', items: [{ qty: 1 }] },
    { at: '2026-12-05', bucket: 'outbound', items: [{ qty: 4 }] }, { at: '2026-12-05', bucket: 'no_awb', items: [{ qty: 9 }] }, { at: '2026-12-05', bucket: 'cancelled', items: [{ qty: 9 }] },
  ];
  const s = I.dailySeries(rows, (d) => d, { days: 3, end: '2026-12-07' });
  assert.deepEqual(s.map((d) => d.date), ['2026-12-05', '2026-12-06', '2026-12-07']);
  assert.deepEqual(s.map((d) => [d.shipped, d.delivered, d.rto, d.outbound]), [[4, 0, 0, 4], [3, 2, 1, 0], [0, 0, 0, 0]]);
});

// ------------------------------------------------------------ the service, against a fake database
function fakeModel(docs) {
  const chain = (list) => ({ select() { return this; }, lean: async () => list, sort() { return this; }, limit() { return this; } });
  return { find: (f = {}) => chain(docs.filter((d) => Object.entries(f).every(([k, v]) => (v && v.$in ? v.$in.includes(d[k]) : v && v.$ne !== undefined ? d[k] !== v.$ne : (typeof v === 'object' && v !== null ? true : d[k] === v))))), findOne: () => ({ lean: async () => null }), findOneAndUpdate: async () => null };
}
function loadService(db) {
  const orig = Module._load;
  const models = { deskBus: new (require('events').EventEmitter)(), ShipwayShipment: fakeModel(db.ships), ShopifyOrder: fakeModel(db.shops), DeskOrder: fakeModel(db.desks), ShipCase: fakeModel(db.cases), Order: fakeModel(db.sheet || []), Setting: fakeModel([]) };
  Module._load = function (req, ...r) { return /models$/.test(req) && !/node_modules/.test(req) ? models : orig.call(this, req, ...r); };
  try { delete require.cache[require.resolve('../src/services/inventoryService')]; return require('../src/services/inventoryService'); } finally { Module._load = orig; }
}
const iso = (d) => new Date(d);
const db = {
  ships: [
    { orderId: 1, found: true, group: 'delivered', awb: 'D1', carrier: 'Delhivery', statusCode: 'DEL', status: 'Delivered' },
    { orderId: 2, found: true, group: 'transit', awb: 'T2', carrier: 'Bluedart', statusCode: 'INT', status: 'In transit' },
    { orderId: 3, found: true, group: 'rto', awb: 'R3', carrier: 'Delhivery', statusCode: 'RTD', status: 'RTO delivered', history: [{ code: 'RTO', at: iso('2026-12-01') }] },
    { orderId: 4, found: true, group: 'rto', awb: 'R4', carrier: 'Delhivery', statusCode: 'RTO', status: 'RTO in transit', history: [{ code: 'RTO', at: iso('2026-12-04') }] },
    { orderId: 5, found: true, group: 'transit', awb: '', carrier: 'Bluedart', statusCode: 'SCH', status: 'Shipment booked' },
    { orderId: 6, found: true, group: 'rto', awb: 'R6', carrier: 'Xpress', statusCode: 'RTD', status: 'RTO delivered', history: [{ code: 'RTO', at: iso('2026-11-30') }] },
  ],
  shops: [
    { orderId: 1, name: '#1', createdAt: iso('2026-11-20'), total: 500, items: [{ title: 'Tarot Deck', quantity: 2 }], customer: { name: 'A' }, address: { city: 'Pune' } },
    { orderId: 2, name: '#2', createdAt: iso('2026-12-05'), total: 300, items: [{ title: 'Tarot Deck', quantity: 1 }, { title: 'Candle', quantity: 1 }] },
    { orderId: 3, name: '#3', createdAt: iso('2026-11-25'), total: 300, items: [{ title: 'Candle', quantity: 3 }] },
    { orderId: 4, name: '#4', createdAt: iso('2026-11-28'), total: 300, items: [{ title: 'Tarot Deck', quantity: 1 }] },
    { orderId: 5, name: '#5', createdAt: iso('2026-12-06'), total: 300, items: [{ title: 'Candle', quantity: 1 }] },
    { orderId: 6, name: '#6', createdAt: iso('2026-11-20'), total: 300, items: [{ title: 'Tarot Deck', quantity: 1 }], test: false },
  ],
  desks: [], sheet: [],
  cases: [{ orderId: 6, type: 'rto', received: { at: iso('2026-12-02'), by: 'Asha', result: 'damaged' } }],
};

test('service: product-wise report from shipments, items and the RTO tick', async () => {
  const svc = loadService(db);
  const r = await svc.report({});
  const deck = r.products.find((p) => p.key === 'tarot deck'); const candle = r.products.find((p) => p.key === 'candle');
  // Tarot Deck: delivered 2 (#1), on the way 1 (#2), RTO back 1 (#4), damaged 1 (#6)
  assert.equal(deck.initial, 100); assert.equal(deck.delivered, 2); assert.equal(deck.outbound, 1); assert.equal(deck.rto_back, 1); assert.equal(deck.rto_damaged, 1);
  assert.equal(deck.available, 100 - (2 + 1 + 1 + 1));
  // Candle: on the way 1 (#2), RTO reached us, not checked in, 3 (#3); #5 has no AWB yet so it is not counted
  assert.equal(candle.outbound, 1); assert.equal(candle.rto_origin, 3); assert.equal(candle.no_awb, 1); assert.equal(candle.available, 100 - 4);
  assert.equal(r.noAwb.orders, 1); assert.equal(r.awbOrders, 5); assert.equal(r.toCheck.orders, 2);
  assert.equal(r.total.initial, 200);
});

test('service: window filter, the order list by bucket, and the AWB check', async () => {
  const svc = loadService(db);
  const r = await svc.report({ window: 'custom', from: '2026-12-05', to: '2026-12-06' });
  assert.equal(r.orders, 2); // #2 and #5 were ordered on those days
  const open = await svc.orders({ bucket: 'rto_open' });
  assert.deepEqual(open.items.map((o) => o.orderName).sort(), ['#3', '#4']);
  assert.equal(open.items.find((o) => o.orderName === '#4').days >= 0, true);
  const checked = await svc.orders({ bucket: 'rto_damaged' });
  assert.equal(checked.items[0].check.label, 'Product damaged'); assert.equal(checked.items[0].check.by, 'Asha');
  assert.equal((await svc.orders({ bucket: 'all', q: 'r4' })).total, 1); // search by AWB
  assert.equal((await svc.orders({ product: 'candle', bucket: 'awb' })).total, 2);
  const hit = await svc.lookup('t2');
  assert.equal(hit.found, true); assert.equal(hit.items[0].orderName, '#2'); assert.equal(hit.items[0].hasAwb, true);
  const noAwb = await svc.lookup('5');
  assert.equal(noAwb.items[0].hasAwb, false); assert.equal(noAwb.items[0].bucket, 'no_awb');
  assert.equal((await svc.lookup('NOPE123')).found, false);
  await assert.rejects(() => svc.lookup('  '), /AWB number or an order number/);
  await assert.rejects(() => svc.check({ name: 'x' }, 3, { result: 'broken' }), /received fine, product damaged or wrong product/);
});
