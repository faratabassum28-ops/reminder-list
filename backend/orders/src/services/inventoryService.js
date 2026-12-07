// Inventory: product-wise stock, what is on the way, what was delivered, and what came back (RTO) and in what condition.
// Everything is READ from data the app already holds (Shipway / Shiprocket tracking, Shopify items, the dispatch desk, the team's RTO ticks).
// The only things stored here are the opening stock per product and the result the team gives when an RTO parcel is checked in.
// The rules live in lib/inventory.js.
const { ShipwayShipment, ShopifyOrder, DeskOrder, ShipCase, Order, Setting, deskBus } = require('../models');
const I = require('../lib/inventory');
const C = require('../lib/cases');
const { resolveWindow } = require('../lib/windows');
const { fmtDate, parseYmd } = require('../lib/istTime');
const { displayName } = require('../lib/orderKey');

const day = 86400000;
const httpErr = C.httpErr;
const CONF_KEY = 'inventory.config';
const SHOP_SEL = 'orderId name createdAt total items tracking test address.city customer.name cancelledAt';

// ---------------------------------------------------------------- settings
async function getConfig() {
  const s = await Setting.findOne({ key: CONF_KEY }).lean();
  const v = (s && s.value) || {};
  return { defaultInitial: v.defaultInitial == null ? I.DEFAULT_INITIAL : v.defaultInitial, initial: v.initial || {} };
}
async function saveConfig(body = {}) {
  const next = I.normaliseConfig(body, await getConfig());
  await Setting.findOneAndUpdate({ key: CONF_KEY }, { key: CONF_KEY, value: next }, { upsert: true });
  bust();
  return next;
}

// ---------------------------------------------------------------- every order that has (or is about to have) an AWB
// Kept for a few seconds per grouping, and dropped the moment any desk order or RTO tick changes.
const cache = new Map();
const TTL = 20000;
const bust = () => cache.clear();
deskBus.on('write', bust);

function loadRows(by) {
  const hit = cache.get(by);
  if (hit && Date.now() - hit.at < TTL) return hit.p; // the stored promise: two screens asking at once share one load
  const p = build(by);
  cache.set(by, { at: Date.now(), p });
  p.catch(() => { if (cache.get(by) && cache.get(by).p === p) cache.delete(by); });
  return p;
}

async function build(by) {
  {
    const [ships, desks] = await Promise.all([
      ShipwayShipment.find({ found: true }).select('orderId provider status statusCode group carrier awb statusAt changedAt checkedAt history.code history.at').lean(),
      DeskOrder.find({ stage: { $in: ['dispatch', 'dispatched'] } }).select('orderId stage orderAt dq.awb dq.packed.awb dispatch.awb dispatch.at dispatch.courier').lean(),
    ]);
    const shipBy = new Map(ships.map((s) => [s.orderId, s]));
    const deskBy = new Map(desks.map((d) => [d.orderId, d]));
    const ids = [...new Set([...shipBy.keys(), ...deskBy.keys()])];
    const rtoIds = ships.filter((s) => s.group === 'rto').map((s) => s.orderId);
    const [shops, cases] = await Promise.all([
      ShopifyOrder.find({ orderId: { $in: ids } }).select(SHOP_SEL).lean(),
      ShipCase.find({ type: 'rto', orderId: { $in: rtoIds } }).select('orderId received').lean(),
    ]);
    const shopBy = new Map(shops.map((s) => [s.orderId, s]));
    const caseBy = new Map(cases.map((c) => [c.orderId, c]));
    // orders from before Shopify was connected only have the sheet's free-text product column
    const noShop = ids.filter((id) => !shopBy.has(id));
    const sheet = noShop.length ? await Order.find({ orderId: { $in: noShop }, excluded: null }).select('orderId orderDate product name amount').lean() : [];
    const sheetBy = new Map(sheet.map((o) => [o.orderId, o]));

    const now = Date.now();
    const rows = [];
    for (const id of ids) {
      const ship = shipBy.get(id) || null; const desk = deskBy.get(id) || null; const shop = shopBy.get(id) || null; const sh = sheetBy.get(id) || null;
      if (shop && shop.test) continue;
      if (!shop && !sh && !ship) continue;
      const awb = I.awbOf({ ship, desk, shop });
      const rto = caseBy.get(id) || null;
      const bucket = I.bucketOf({ ship, rto, desk, awb });
      const rec = rto && rto.received && rto.received.at ? rto.received : null;
      const since = ship && ship.group === 'rto' ? C.rtoSince(ship) : null;
      rows.push({
        orderId: id, orderName: (shop && shop.name) || displayName(id), awb, bucket,
        courier: (ship && ship.carrier) || (desk && desk.dispatch && desk.dispatch.courier) || (desk && desk.dq && desk.dq.awb && desk.dq.awb.courier) || '',
        provider: (ship && ship.provider) || '', status: ship ? ship.status : (desk ? 'Handed over, not tracked yet' : ''), statusCode: ship ? ship.statusCode : '',
        items: I.itemsOf(shop, sh && sh.product, by),
        name: (shop && shop.customer && shop.customer.name) || (sh && sh.name) || '', city: (shop && shop.address && shop.address.city) || '',
        total: shop && shop.total != null ? shop.total : (sh && sh.amount != null ? sh.amount : null),
        at: (shop && shop.createdAt) || (sh && sh.orderDate) || (desk && desk.orderAt) || (ship && (ship.statusAt || ship.checkedAt)) || null,
        shippedAt: (desk && desk.dispatch && desk.dispatch.at) || null,
        since, days: since ? Math.max(0, Math.floor((now - new Date(since)) / day)) : null,
        check: rec ? { result: I.RESULTS.includes(rec.result) ? rec.result : '', label: I.RESULTS.includes(rec.result) ? I.RESULT_LABEL[rec.result] : 'Received, not verified', at: rec.at, by: rec.by, note: rec.note || '' } : null,
      });
    }
    return rows;
  }
}

const byOf = (q) => (q && q.by === 'variant' ? 'variant' : 'product');
function windowOf(q = {}) {
  const key = q.window || 'all_time';
  if (key === 'all_time') return { key, label: 'All time', start: null, end: null };
  const w = resolveWindow(key, new Date(), { from: q.from, to: q.to });
  return { key, label: w.label, start: w.start || null, end: w.end || null };
}
const inWindow = (w) => (r) => !w.start || (r.at && new Date(r.at) >= w.start && new Date(r.at) < w.end);

// ---------------------------------------------------------------- the report
async function report(q = {}) {
  const by = byOf(q);
  const [all, conf] = await Promise.all([loadRows(by), getConfig()]);
  const w = windowOf(q);
  let rows = all.filter(inWindow(w));
  const search = String(q.product || '').trim().toLowerCase();
  if (search) rows = rows.filter((r) => r.items.some((i) => i.key === search || i.name.toLowerCase().includes(search)));

  const extra = Object.entries(conf.initial || {}).map(([key, v]) => ({ key, name: v.name || key }));
  // only the real product rows go into the maths ("no AWB" and "cancelled" are reported next to it, not inside the stock numbers)
  const stockRows = rows;
  const { products, total } = I.summarise(stockRows, conf, { extraProducts: search ? [] : extra });

  const today = fmtDate(new Date());
  const daily = I.dailySeries(rows.map((r) => ({ ...r })), (d) => (d ? fmtDate(new Date(d)) : null), { days: 30, end: today });
  const noAwb = rows.filter((r) => r.bucket === 'no_awb');
  const rtoOpen = rows.filter((r) => I.COMING_BACK.includes(r.bucket));
  const aging = [['0-2 days', 0, 2], ['3-5 days', 3, 5], ['6-10 days', 6, 10], ['11+ days', 11, 9999]].map(([label, lo, hi]) => ({ label, orders: rtoOpen.filter((r) => r.days != null && r.days >= lo && r.days <= hi).length }));
  const couriers = new Map();
  for (const r of rows) {
    if (!['delivered', 'rto_back', 'rto_origin', 'rto_check', 'rto_fine', 'rto_damaged', 'rto_wrong'].includes(r.bucket)) continue;
    const k = r.courier || 'Unknown'; const c = couriers.get(k) || { courier: k, delivered: 0, rto: 0, damaged: 0 };
    if (r.bucket === 'delivered') c.delivered++; else { c.rto++; if (r.bucket === 'rto_damaged' || r.bucket === 'rto_wrong') c.damaged++; }
    couriers.set(k, c);
  }
  const unitsOf = (list) => list.reduce((n, r) => n + r.items.reduce((m, i) => m + i.qty, 0), 0);
  return {
    now: new Date(), by, range: { key: w.key, label: w.label, start: w.start ? fmtDate(w.start) : null, end: w.end ? fmtDate(new Date(w.end - 1)) : null },
    config: conf, products, total, daily, aging,
    couriers: [...couriers.values()].sort((a, b) => (b.delivered + b.rto) - (a.delivered + a.rto)).slice(0, 8),
    orders: rows.length, awbOrders: rows.length - noAwb.length,
    noAwb: { orders: noAwb.length, units: unitsOf(noAwb) },
    cancelled: { orders: rows.filter((r) => r.bucket === 'cancelled').length, units: unitsOf(rows.filter((r) => r.bucket === 'cancelled')) },
    toCheck: { orders: rtoOpen.length, atOrigin: rows.filter((r) => r.bucket === 'rto_origin' || r.bucket === 'rto_check').length },
  };
}

// ---------------------------------------------------------------- the list of orders behind the numbers
const VIRTUAL = {
  rto_open: (r) => I.COMING_BACK.includes(r.bucket),
  rto_all: (r) => r.bucket.startsWith('rto'),
  rto_checked: (r) => ['rto_fine', 'rto_damaged', 'rto_wrong'].includes(r.bucket),
  awb: (r) => r.bucket !== 'no_awb',
  all: () => true,
};
const rowOut = (r) => ({
  orderId: r.orderId, orderName: r.orderName, awb: r.awb, hasAwb: !!r.awb, bucket: r.bucket, label: I.BUCKET_LABEL[r.bucket], courier: r.courier, provider: r.provider,
  status: r.status, statusCode: r.statusCode, items: r.items, units: r.items.reduce((n, i) => n + i.qty, 0), name: r.name, city: r.city, total: r.total,
  at: r.at, since: r.since, days: r.days, check: r.check,
});
async function orders(q = {}) {
  const by = byOf(q);
  const all = await loadRows(by);
  const w = windowOf(q);
  let rows = all.filter(inWindow(w));
  const b = String(q.bucket || 'all');
  if (VIRTUAL[b]) rows = rows.filter(VIRTUAL[b]); else if (I.BUCKETS.includes(b)) rows = rows.filter((r) => r.bucket === b);
  const prod = String(q.product || '').trim().toLowerCase();
  if (prod) rows = rows.filter((r) => r.items.some((i) => i.key === prod));
  const t = String(q.q || '').trim().replace(/^#/, '').toLowerCase();
  if (t) rows = rows.filter((r) => String(r.orderId).includes(t) || r.awb.toLowerCase().includes(t) || (r.name || '').toLowerCase().includes(t) || r.items.some((i) => i.name.toLowerCase().includes(t)));
  const rtoView = b.startsWith('rto');
  rows.sort((a, c) => (rtoView ? new Date(c.since || 0) - new Date(a.since || 0) : new Date(c.at || 0) - new Date(a.at || 0)));
  const limit = Math.min(200, Math.max(1, parseInt(q.limit) || 50));
  const page = Math.max(1, parseInt(q.page) || 1);
  const counts = Object.fromEntries(I.BUCKETS.map((k) => [k, 0]));
  for (const r of all.filter(inWindow(w))) counts[r.bucket]++;
  return { total: rows.length, page, limit, counts, items: rows.slice((page - 1) * limit, page * limit).map(rowOut) };
}

// ---------------------------------------------------------------- "is there an AWB?" lookup: type an AWB or an order number
async function lookup(raw, q = {}) {
  const term = String(raw || '').replace(/\s+/g, '').replace(/^#/, '').toUpperCase();
  if (!term) throw httpErr(400, 'Type an AWB number or an order number');
  const rows = await loadRows(byOf(q));
  const hit = rows.filter((r) => (r.awb && r.awb === term) || (/^\d{1,10}$/.test(term) && r.orderId === Number(term)));
  if (!hit.length) return { found: false, term, message: `No order with AWB or order number ${term} has been handed to a courier. If the AWB was just made, wait a minute for the next sync.` };
  return { found: true, term, items: hit.map(rowOut) };
}

// ---------------------------------------------------------------- check an RTO parcel in: fine / damaged / wrong product
async function check(user, orderId, { result, note } = {}) {
  const undo = result === null || result === 'undo' || result === '';
  if (!undo && !I.RESULTS.includes(result)) throw httpErr(400, 'Pick one: received fine, product damaged or wrong product.');
  const out = await require('./caseService').rtoMark(user, orderId, { received: !undo, result: undo ? '' : result, note });
  bust();
  return { ...out, result: undo ? null : result };
}

module.exports = { getConfig, saveConfig, report, orders, lookup, check, loadRows, bust };
