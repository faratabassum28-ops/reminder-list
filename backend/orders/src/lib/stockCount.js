// Warehouse + office stock of the zodiac bracelets. Pure rules, no database.
// The count starts at one moment with what is physically in each place. From then on:
//   warehouse = opening - moved to office + received + corrections
//   office    = opening + moved from warehouse + received - sent out + returned (RTO delivered) + corrections
// What was sent out and what came back is read from Shopify (fulfilment + tags) each time, so nothing is deducted twice.
//   fulfilled or tagged in transit        -> sent out
//   tagged RTO initiated                  -> expected RTO (not back in stock yet)
//   tagged RTO delivered                  -> back in stock
//   cancelled after it left               -> expected RTO
//   cancelled before it left              -> never deducted

const LOW_BELOW = 200;
const MOVE_TYPES = ['transfer', 'received_warehouse', 'received_office', 'correct_warehouse', 'correct_office'];
// suggested: the opening count from the stock sheet of 26/12 (warehouse, office after that day's dispatch)
const ITEMS = [
  ['aquarius', 'Aquarius', /\b(aquarius|aqurious)\b/i, 1238, 3],
  ['cancer', 'Cancer', /\bcancer\b/i, 110, 17],
  ['pisces', 'Pisces', /\bpisces\b/i, 98, 7],
  ['scorpio', 'Scorpio', /\bscorpio\b/i, 199, 34],
  ['leo', 'Leo', /\bleo\b/i, 416, 9],
  ['aries', 'Aries', /\baries\b/i, 142, 6],
  ['gemini', 'Gemini', /\bgemini\b/i, 333, 16],
  ['taurus', 'Taurus', /\btaurus\b/i, 219, 7],
  ['sagittarius', 'Sagittarius', /\bsagittarius\b/i, 243, 8],
  ['libra', 'Libra', /\blibra\b/i, 581, 20],
  ['virgo', 'Virgo', /\bvirgo\b/i, 181, 46],
  ['capricorn', 'Capricorn', /\bcapricorn\b/i, 612, 34],
].map(([key, name, re, warehouse, office]) => ({ key, name, re, suggested: { warehouse, office } }));

// Which item is this order line? Only zodiac bracelets; a line naming no sign or several signs is not guessed.
function matchItem(title, variant) {
  const text = `${title || ''} ${variant || ''}`;
  if (!/zodiac|bracelet/i.test(text)) return null;
  const hits = ITEMS.filter((i) => i.re.test(text));
  return hits.length === 1 ? hits[0].key : null;
}

const httpErr = (status, message) => Object.assign(new Error(message), { status });
const whole = (v, what, { signed = false } = {}) => {
  const n = Number(v);
  if (v === '' || v === null || !Number.isInteger(n) || (!signed && n < 0) || Math.abs(n) > 1000000) throw httpErr(400, `${what}: type a whole number`);
  return n;
};

function newCount(body = {}, by = '', now = new Date()) {
  const opening = {};
  for (const i of ITEMS) {
    const o = (body.opening || {})[i.key] || {};
    opening[i.key] = { warehouse: whole(o.warehouse, `${i.name} warehouse`), office: whole(o.office, `${i.name} office`) };
  }
  return { startedAt: now, startedBy: by, lowBelow: LOW_BELOW, opening, moves: [] };
}

function newMove(body = {}, by = '', now = new Date()) {
  const item = ITEMS.find((i) => i.key === body.key);
  if (!item) throw httpErr(400, 'Pick an item');
  if (!MOVE_TYPES.includes(body.type)) throw httpErr(400, 'Pick what happened');
  const correction = body.type.startsWith('correct_');
  const qty = whole(body.qty, 'Quantity', { signed: correction });
  if (!qty) throw httpErr(400, 'Quantity cannot be 0');
  const note = String(body.note || '').trim().slice(0, 200);
  if (correction && !note) throw httpErr(400, 'Write why you are correcting the count');
  return { at: now, by, type: body.type, key: item.key, qty, note };
}

const DAY = 24 * 60 * 60 * 1000;
const WAITING_DAYS = 15; // older unfulfilled orders are not counted as waiting to ship
const plain = (t) => String(t || '').toLowerCase().replace(/[^a-z]/g, '');

// One Shopify tag -> what it says about the parcel. "rto_prediction_high" and "High RTO" are risk scores, not returns.
function readTag(tag) {
  const t = plain(tag);
  if (/prediction|risk|^(high|low|medium)rto/.test(t)) return null;
  if (/^rto.*(initiat|intransit|ofd|outfordelivery|pending|undelivered)/.test(t) || t === 'rto') return 'rto_coming';
  if (/^rto.*(delivered|received)/.test(t)) return 'rto_back';
  if (/^(intransit|shipped|pickedup|outfordelivery|delivered|undelivered|ndr)/.test(t)) return 'sent';
  return null;
}

// Where is this order's parcel? courierMoved: courier tracking shows it left (only used to check cancelled orders).
function stateOf(o, courierMoved = false) {
  const tags = new Set((o.tags || []).map(readTag));
  const fulfilled = o.shipLive === true || /^(FULFILLED|PARTIALLY_FULFILLED)$/.test(o.fulfillmentStatus || '');
  if (tags.has('rto_back')) return 'returned';
  if (tags.has('rto_coming')) return 'expected';
  if (o.cancelledAt) return fulfilled || tags.has('sent') || courierMoved ? 'expected' : 'stayed';
  return fulfilled || tags.has('sent') ? 'sent' : 'waiting';
}

// true = left after the count started (so it must come off), false = it was already gone, null = cannot tell
function leftAfter(o, start) {
  if (o.shippedAt) return new Date(o.shippedAt) >= start;
  if (/^(FULFILLED|PARTIALLY_FULFILLED)$/.test(o.fulfillmentStatus || '')) return false; // saved before fulfilment dates were kept
  return new Date(o.createdAt) >= start ? true : null;
}

// orders: Shopify orders. courierMoved: Set of orderIds. count.oldReturns: already back before the count started.
function summarise(count, orders = [], { courierMoved = new Set(), now = new Date(), todayFrom = new Date(now - DAY) } = {}) {
  const start = new Date(count.startedAt);
  const zero = () => Object.fromEntries(ITEMS.map((i) => [i.key, 0]));
  const sent = zero(), back = zero(), expected = zero(), waiting = zero(), today = zero(), other = new Map();
  const oldReturns = new Set(count.oldReturns || []);
  const expectedOrders = [];
  let todayOrders = 0, sentOrders = 0, unsure = 0;
  for (const o of orders) {
    const state = stateOf(o, courierMoved.has(o.orderId));
    const isToday = !o.cancelledAt && new Date(o.createdAt) >= todayFrom;
    if (isToday) todayOrders += 1;
    // a cancelled or returned order can read 0 items in Shopify after a refund, but the parcel still holds what was ordered
    const gone = state === 'expected' || state === 'returned';
    const lines = (o.items || []).map((it) => ({
      title: it.title, key: matchItem(it.title, it.variantTitle),
      qty: Number((gone ? it.orderedQuantity : null) ?? it.quantity ?? 1) || 0,
    }));
    const add = (into) => lines.forEach((l) => { if (l.key) into[l.key] += l.qty; });
    if (isToday) add(today);
    if (state === 'waiting' && now - new Date(o.createdAt) <= WAITING_DAYS * DAY) add(waiting);
    const after = state === 'waiting' || state === 'stayed' ? false : leftAfter(o, start);
    if (after === null && state === 'sent') unsure += 1;
    if (after) {
      add(sent); sentOrders += 1;
      for (const l of lines) if (!l.key && l.qty) other.set(l.title || 'Unknown product', (other.get(l.title || 'Unknown product') || 0) + l.qty);
    }
    if (state === 'returned' && !oldReturns.has(o.orderId)) add(back);
    if (state === 'expected' && lines.some((l) => l.key)) {
      add(expected);
      expectedOrders.push({ name: o.name || `#${o.orderId}`, why: o.cancelledAt ? 'Cancelled after it left' : 'RTO initiated', items: lines.filter((l) => l.key).map((l) => `${ITEMS.find((i) => i.key === l.key).name} ×${l.qty}`).join(', ') });
    }
  }
  const lowBelow = count.lowBelow || LOW_BELOW;
  const rows = ITEMS.map((i) => {
    const o = count.opening[i.key] || { warehouse: 0, office: 0 };
    let warehouse = o.warehouse, office = o.office - sent[i.key] + back[i.key];
    for (const m of count.moves || []) {
      if (m.key !== i.key) continue;
      if (m.type === 'transfer') { warehouse -= m.qty; office += m.qty; }
      else if (m.type.endsWith('_warehouse')) warehouse += m.qty;
      else office += m.qty;
    }
    const total = warehouse + office;
    return {
      key: i.key, name: i.name, warehouse, office, total, opening: o.warehouse + o.office, today: today[i.key], waiting: waiting[i.key],
      free: total - waiting[i.key], dispatched: sent[i.key], expected: expected[i.key], returned: back[i.key], low: total < lowBelow,
    };
  });
  return {
    lowBelow, rows, low: rows.filter((r) => r.low).sort((a, b) => a.total - b.total),
    todayOrders, dispatchedOrders: sentOrders, unsure, expectedOrders: expectedOrders.slice(-100).reverse(),
    notTracked: [...other].map(([title, qty]) => ({ title, qty })).sort((a, b) => b.qty - a.qty),
  };
}

module.exports = { ITEMS, LOW_BELOW, MOVE_TYPES, matchItem, newCount, newMove, readTag, stateOf, summarise };
