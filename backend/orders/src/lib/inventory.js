// Inventory: where is every unit of every product? Pure rules, no database, no network (the service feeds this the rows).
//
// Every order that has an AWB sits in exactly ONE of these places. Units (not orders) are counted, so a 2-pack counts twice.
//   outbound     on the way to the customer (picked up, in transit, out for delivery, NDR ...)
//   delivered    reached the customer
//   rto_back     RTO: on the way back to us
//   rto_origin   RTO: the courier says it reached us, but nobody has checked the parcel in yet
//   rto_check    RTO: ticked "received" on the RTO page without saying what was inside (still to be checked)
//   rto_fine     RTO received, product fine  -> goes back on the shelf
//   rto_damaged  RTO received, product damaged -> cannot be sold
//   rto_wrong    RTO received, wrong product came back -> cannot be sold until sorted
//   lost         the courier lost it
// Left out of the stock maths (shown on their own):
//   no_awb       order exists but there is no AWB yet, so nothing has left the building
//   cancelled    the shipment was cancelled at the courier, the units never left
//
//   available = opening stock - everything that left (outbound + delivered + coming back + damaged + wrong + lost)
// A parcel that comes back fine is NOT subtracted, so it is "added back" without any extra step.

const RESULTS = ['fine', 'damaged', 'wrong'];
const RESULT_LABEL = { fine: 'Received - fine', damaged: 'Product damaged', wrong: 'Wrong product' };
const DEFAULT_INITIAL = 100;
const MAX_INITIAL = 1000000;

const BUCKETS = ['outbound', 'delivered', 'rto_back', 'rto_origin', 'rto_check', 'rto_fine', 'rto_damaged', 'rto_wrong', 'lost', 'cancelled', 'no_awb'];
const BUCKET_LABEL = {
  outbound: 'On the way to customer', delivered: 'Delivered', rto_back: 'RTO on the way back', rto_origin: 'RTO reached us, to check in',
  rto_check: 'RTO received, to verify', rto_fine: 'RTO received - fine', rto_damaged: 'RTO - product damaged', rto_wrong: 'RTO - wrong product',
  lost: 'Lost', cancelled: 'Cancelled at courier', no_awb: 'No AWB yet',
};
// Units that have physically left the shelf (what "available" subtracts).
const LEFT = ['outbound', 'delivered', 'rto_back', 'rto_origin', 'rto_check', 'rto_damaged', 'rto_wrong', 'lost'];
const COMING_BACK = ['rto_back', 'rto_origin', 'rto_check'];

const clean = (v) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

// ---------------------------------------------------------------- products
const isDefaultVariant = (v) => !v || /^default( title)?$/i.test(clean(v));
// One name for the same product however it was typed: "Tarot  Deck" and "tarot deck" are one product.
function productKey(title, variant, by = 'product') {
  const t = clean(title).toLowerCase();
  if (by === 'variant' && !isDefaultVariant(variant)) return `${t} - ${clean(variant).toLowerCase()}`;
  return t;
}
function productName(title, variant, by = 'product') {
  const t = clean(title) || 'Unknown product';
  return by === 'variant' && !isDefaultVariant(variant) ? `${t} - ${clean(variant)}` : t;
}
// The products inside one order. shop.items is exact; the old sheet only has a free-text "product" column.
// -> [{ key, name, qty }]. An order with no product information at all is "Unknown product" so its units are still counted.
function itemsOf(shop, fallbackText, by = 'product') {
  const out = new Map();
  const add = (title, variant, qty) => {
    const key = productKey(title, variant, by) || 'unknown product';
    const q = Math.max(1, Math.round(num(qty)) || 1);
    const cur = out.get(key);
    if (cur) cur.qty += q; else out.set(key, { key, name: productName(title, variant, by), qty: q });
  };
  const list = (shop && Array.isArray(shop.items) ? shop.items : []).filter((i) => i && clean(i.title));
  if (list.length) list.forEach((i) => add(i.title, i.variantTitle, i.quantity == null ? 1 : i.quantity));
  else if (clean(fallbackText)) clean(fallbackText).split(/\s*[,;\n]\s*/).filter(Boolean).forEach((t) => add(t.replace(/\s*[x×]\s*\d+\s*$/i, ''), '', (t.match(/[x×]\s*(\d+)\s*$/i) || [])[1] || 1));
  else add('Unknown product', '', 1);
  return [...out.values()];
}

// ---------------------------------------------------------------- AWB
// The AWB of an order, from wherever it is known: the shipping service, the dispatch desk (typed or given), or Shopify's fulfilment.
function awbOf({ ship, desk, shop } = {}) {
  const d = desk || {}; const dq = d.dq || {};
  const cands = [ship && ship.awb, dq.packed && dq.packed.awb, dq.awb && dq.awb.awb, d.dispatch && d.dispatch.awb, ...((shop && shop.tracking) || []).map((t) => t && t.number)];
  const hit = cands.map((a) => clean(a).replace(/\s+/g, '').toUpperCase()).find(Boolean);
  return hit || '';
}

// ---------------------------------------------------------------- where is this order?
// ship: ShipwayShipment | null   rto: the RTO case ({ received: { at, result } }) | null   desk: DeskOrder | null
function bucketOf({ ship, rto, desk, awb }) {
  if (!awb) return 'no_awb';
  const group = ship && ship.found !== false ? ship.group : null;
  if (group === 'delivered') return 'delivered';
  if (group === 'cancelled') return 'cancelled';
  if (group === 'lost') return 'lost';
  if (group === 'rto') {
    const rec = rto && rto.received && rto.received.at ? rto.received : null;
    if (rec) return RESULTS.includes(rec.result) ? `rto_${rec.result}` : 'rto_check';
    return String((ship && ship.statusCode) || '').toUpperCase() === 'RTD' ? 'rto_origin' : 'rto_back';
  }
  if (group === 'reverse') return 'cancelled'; // a customer-return shipment is not a forward movement: keep it out of the stock maths
  // in transit, NDR, booked, pending, or an AWB the dispatch desk knows but the service has not reported yet
  return ship || (desk && (desk.stage === 'dispatched' || desk.stage === 'dispatch')) ? 'outbound' : 'no_awb';
}

// ---------------------------------------------------------------- settings
// { defaultInitial, initial: { key: { name, qty } } }; anything invalid falls back to the default.
function normaliseConfig(body = {}, cur = {}) {
  const fail = (m) => { throw Object.assign(new Error(m), { status: 400 }); };
  const next = { defaultInitial: cur.defaultInitial == null ? DEFAULT_INITIAL : cur.defaultInitial, initial: { ...(cur.initial || {}) } };
  const check = (v, what) => { const n = Number(v); if (!Number.isInteger(n) || n < 0 || n > MAX_INITIAL) fail(`${what}: type a whole number from 0 to ${MAX_INITIAL.toLocaleString('en-IN')}`); return n; };
  if (body.defaultInitial !== undefined) next.defaultInitial = check(body.defaultInitial, 'Opening stock');
  if (body.initial && typeof body.initial === 'object') {
    for (const [rawKey, v] of Object.entries(body.initial)) {
      const key = clean(rawKey).toLowerCase();
      if (!key) continue;
      if (v === null || v === '' || v === undefined) { delete next.initial[key]; continue; } // empty = back to the default
      const qty = check(typeof v === 'object' ? v.qty : v, clean(rawKey));
      next.initial[key] = { name: clean(typeof v === 'object' && v.name ? v.name : (next.initial[key] && next.initial[key].name) || rawKey), qty };
    }
  }
  if (Object.keys(next.initial).length > 2000) fail('Too many products');
  return next;
}
const initialOf = (conf, key) => { const o = conf && conf.initial && conf.initial[key]; return o ? { qty: o.qty, custom: true } : { qty: conf && conf.defaultInitial != null ? conf.defaultInitial : DEFAULT_INITIAL, custom: false }; };

// ---------------------------------------------------------------- the report
const zero = () => Object.fromEntries(BUCKETS.map((b) => [b, 0]));
const pctOf = (n, d) => (d > 0 ? Math.round((n / d) * 1000) / 10 : null);

// rows: [{ orderId, bucket, items: [{ key, name, qty }], ... }]. conf: settings. Returns product rows (A-Z) and the grand total.
function summarise(rows, conf = {}, { extraProducts = [] } = {}) {
  const prod = new Map();
  const ensure = (key, name) => { let p = prod.get(key); if (!p) { p = { key, name, units: zero(), orders: zero() }; prod.set(key, p); } return p; };
  for (const r of rows) for (const it of r.items) { const p = ensure(it.key, it.name); p.units[r.bucket] += it.qty; p.orders[r.bucket] += 1; }
  // products with an opening count that nothing has shipped yet still show (100 on the shelf, 0 moved)
  for (const e of extraProducts) ensure(e.key, e.name);

  const products = [...prod.values()].map((p) => {
    const u = p.units; const ini = initialOf(conf, p.key);
    const left = LEFT.reduce((n, b) => n + u[b], 0);
    const back = COMING_BACK.reduce((n, b) => n + u[b], 0);
    const available = ini.qty - left;
    const shipped = left + u.rto_fine; // every unit that carried an AWB (fine returns included)
    const closed = u.delivered + u.rto_back + u.rto_origin + u.rto_check + u.rto_fine + u.rto_damaged + u.rto_wrong; // not lost, not still outbound
    const rtoTotal = back + u.rto_fine + u.rto_damaged + u.rto_wrong;
    const health = available < 0 ? 'oversold' : available === 0 ? 'out' : ini.qty > 0 && available <= ini.qty * 0.2 ? 'low' : 'ok';
    return {
      key: p.key, name: p.name, initial: ini.qty, custom: ini.custom,
      shipped, ...u, comingBack: back, rtoTotal,
      available, projected: available + back, // projected = if every parcel still coming back turns out fine
      notSellable: u.rto_damaged + u.rto_wrong,
      deliveredPct: pctOf(u.delivered, closed), rtoPct: pctOf(rtoTotal, closed),
      damagedPct: pctOf(u.rto_damaged + u.rto_wrong, u.rto_fine + u.rto_damaged + u.rto_wrong + u.rto_check),
      health, orderCount: BUCKETS.reduce((n, b) => n + p.orders[b], 0),
    };
  }).sort((a, b) => a.name.localeCompare(b.name));

  const total = { products: products.length, initial: 0, shipped: 0, available: 0, projected: 0, notSellable: 0, comingBack: 0, rtoTotal: 0, ...zero() };
  for (const p of products) {
    for (const k of ['initial', 'shipped', 'available', 'projected', 'notSellable', 'comingBack', 'rtoTotal', ...BUCKETS]) total[k] += p[k];
  }
  const closed = total.delivered + total.comingBack + total.rto_fine + total.rto_damaged + total.rto_wrong;
  total.deliveredPct = pctOf(total.delivered, closed);
  total.rtoPct = pctOf(total.rtoTotal, closed);
  const checked = total.rto_fine + total.rto_damaged + total.rto_wrong;
  total.damagedPct = pctOf(total.rto_damaged + total.rto_wrong, checked + total.rto_check);
  return { products, total };
}

// Orders per day (by order date), split by where they stand now. days: how many days back from `end` (a 'YYYY-MM-DD' string).
function dailySeries(rows, dayOf, { days = 30, end } = {}) {
  const map = new Map();
  for (const r of rows) {
    if (!r.bucket || r.bucket === 'no_awb' || r.bucket === 'cancelled') continue;
    const d = dayOf(r.at); if (!d) continue;
    const e = map.get(d) || { date: d, shipped: 0, delivered: 0, rto: 0, outbound: 0 };
    const units = r.items.reduce((n, i) => n + i.qty, 0);
    e.shipped += units;
    if (r.bucket === 'delivered') e.delivered += units;
    else if (r.bucket === 'outbound') e.outbound += units;
    else if (r.bucket.startsWith('rto')) e.rto += units;
    map.set(d, e);
  }
  const keys = [...map.keys()].sort();
  const last = end || keys[keys.length - 1];
  if (!last) return [];
  const out = [];
  const base = new Date(`${last}T00:00:00Z`);
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(base.getTime() - i * 86400000).toISOString().slice(0, 10);
    out.push(map.get(d) || { date: d, shipped: 0, delivered: 0, rto: 0, outbound: 0 });
  }
  return out;
}

module.exports = {
  RESULTS, RESULT_LABEL, DEFAULT_INITIAL, MAX_INITIAL, BUCKETS, BUCKET_LABEL, LEFT, COMING_BACK,
  productKey, productName, itemsOf, awbOf, bucketOf, normaliseConfig, initialOf, summarise, dailySeries, pctOf, clean,
};
