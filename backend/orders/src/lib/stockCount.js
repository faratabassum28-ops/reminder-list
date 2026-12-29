// Warehouse + office stock of the zodiac bracelets. Pure rules, no database.
// The count starts at one moment with what is physically in each place. From then on:
//   warehouse = opening - moved to office + received + corrections
//   office    = opening + moved from warehouse + received - sent out + returned (RTO delivered) + corrections
// What was sent out and what came back is read from Shopify (fulfilment + tags) each time, so nothing is deducted twice.
//   AWB created (fulfilled)               -> sent out, red until it is in transit, then green
//   AWB cancelled before it moved         -> back in stock
//   tagged RTO initiated                  -> expected RTO (not back in stock yet)
//   tagged RTO delivered                  -> back in stock
//   cancelled after it left               -> expected RTO
//   order cancelled, AWB still open       -> stays out and red until the AWB is cancelled
// Free items are counted separately, each from the moment its own opening stock is entered.

const LOW_BELOW = 200;
const STUCK_HOURS = 48; // red for longer than this is flagged
const MOVE_TYPES = ['transfer', 'transfer_back', 'received_warehouse', 'received_office', 'correct_warehouse', 'correct_office'];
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
].map(([key, name, re, warehouse, office]) => ({ key, name, re, free: false, suggested: { warehouse, office } }));
const FREE = [
  ['rudraksha_pendant', '5 Mukhi Rudraksha Pendant', /rudraksha pendant/i],
  ['selenite_plate', 'Selenite Charging Plate', /selenite.*plate/i],
].map(([key, name, re]) => ({ key, name, re, free: true, suggested: { warehouse: 0, office: 0 } }));
const ALL = [...ITEMS, ...FREE];

// Which item is this order line? A zodiac bracelet comes first: its title may also mention the free gift that comes with it
// ("... + Selenite Charging Plate"), and that must not turn the bracelet into a plate. A line naming several signs is not guessed.
function matchItem(title, variant) {
  const text = `${title || ''} ${variant || ''}`;
  if (/zodiac|bracelet/i.test(text)) {
    const hits = ITEMS.filter((i) => i.re.test(text));
    if (hits.length) return hits.length === 1 ? hits[0].key : null;
  }
  const free = FREE.find((i) => i.re.test(text));
  return free ? free.key : null;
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

// Opening stock of items that have none yet (the free items).
function newOpening(body = {}, count = {}, now = new Date()) {
  const added = {};
  for (const i of FREE) {
    const o = (body.opening || {})[i.key];
    if (!o || (count.opening || {})[i.key]) continue;
    added[i.key] = { warehouse: whole(o.warehouse, `${i.name} warehouse`), office: whole(o.office, `${i.name} office`), at: now };
  }
  if (!Object.keys(added).length) throw httpErr(400, 'Type the stock of an item that has no opening count yet');
  return added;
}

function newMove(body = {}, by = '', now = new Date()) {
  const item = ALL.find((i) => i.key === body.key);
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
  if (t === 'shiprocketrto') return 'rto_coming'; // confirmed: on its way back to us
  if (/^rto.*(initiat|intransit|ofd|outfordelivery|pending|undelivered)/.test(t) || t === 'rto') return 'rto_coming';
  if (/^rto.*(delivered|received)/.test(t)) return 'rto_back';
  if (/^(intransit|shipped|pickedup|outfordelivery|delivered|undelivered|ndr)/.test(t)) return 'sent';
  return null;
}

const COURIER_MOVED = ['transit', 'delivered', 'ndr', 'rto', 'lost'];
const fulfilledIn = (o) => /^(FULFILLED|PARTIALLY_FULFILLED)$/.test(o.fulfillmentStatus || '');

// Has the parcel physically moved? Shopify tags / shipment status, or courier tracking.
function inTransit(o, courier) {
  return o.shipMoved === true || COURIER_MOVED.includes(courier) || (o.tags || []).some((t) => readTag(t));
}

// Where is this order's parcel? courier: the group courier tracking has for it (transit, cancelled ...), if any.
function stateOf(o, courier) {
  const tags = new Set((o.tags || []).map(readTag));
  const awb = o.shipLive === true || fulfilledIn(o);
  if (tags.has('rto_back')) return 'returned';
  if (tags.has('rto_coming')) return 'expected';
  const moved = inTransit(o, courier);
  if (o.cancelledAt && moved) return 'expected';
  if (moved) return 'sent';
  if (awb && courier !== 'cancelled') return 'sent';
  return o.cancelledAt ? 'stayed' : 'waiting';
}

// true = left after `start` (so it must come off), false = it was already gone, null = cannot tell
function leftAfter(o, start) {
  if (o.shippedAt) return new Date(o.shippedAt) >= start;
  if (fulfilledIn(o)) return false; // saved before fulfilment dates were kept
  return new Date(o.createdAt) >= start ? true : null;
}

// orders: Shopify orders. courier: Map orderId -> courier group. count.oldReturns: already back before the count started.
function summarise(count, orders = [], { courier = new Map(), now = new Date(), todayFrom = new Date(now - DAY) } = {}) {
  const start = new Date(count.startedAt);
  const zero = () => Object.fromEntries(ALL.map((i) => [i.key, 0]));
  const sent = zero(), back = zero(), expected = zero(), waiting = zero(), today = zero(), red = zero(), green = zero(), other = new Map();
  const oldReturns = new Set(count.oldReturns || []);
  const opened = Object.fromEntries(ALL.map((i) => [i.key, count.opening[i.key] ? new Date(count.opening[i.key].at || start) : null]));
  const expectedOrders = [], notInTransit = [];
  let todayOrders = 0, sentOrders = 0, unsure = 0;
  for (const o of orders) {
    const group = courier.get(o.orderId);
    const state = stateOf(o, group);
    const isToday = !o.cancelledAt && new Date(o.createdAt) >= todayFrom;
    if (isToday) todayOrders += 1;
    // a cancelled or returned order can read 0 items in Shopify after a refund, but the parcel still holds what was ordered
    const gone = state === 'expected' || state === 'returned' || (state === 'sent' && !!o.cancelledAt);
    const lines = (o.items || []).map((it) => ({
      title: it.title, key: matchItem(it.title, it.variantTitle),
      qty: Number((gone ? it.orderedQuantity : null) ?? it.quantity ?? 1) || 0,
    }));
    const known = lines.filter((l) => l.key && l.qty);
    const add = (into) => known.forEach((l) => { into[l.key] += l.qty; });
    const label = () => known.map((l) => `${ALL.find((i) => i.key === l.key).name} ×${l.qty}`).join(', ');
    const name = o.name || `#${o.orderId}`;
    if (isToday) add(today);
    if (state === 'waiting' && now - new Date(o.createdAt) <= WAITING_DAYS * DAY) add(waiting);
    const out = state !== 'waiting' && state !== 'stayed';
    const moving = out && inTransit(o, group);
    let counted = false;
    if (out) {
      for (const l of known) {
        const after = opened[l.key] ? leftAfter(o, opened[l.key]) : leftAfter(o, start);
        if (!after) continue;
        counted = true;
        sent[l.key] += l.qty;
        if (state === 'sent') (moving ? green : red)[l.key] += l.qty;
      }
    }
    if (out && leftAfter(o, start)) {
      sentOrders += 1;
      for (const l of lines) if (!l.key && l.qty) other.set(l.title || 'Unknown product', (other.get(l.title || 'Unknown product') || 0) + l.qty);
    }
    if (state === 'sent' && leftAfter(o, start) === null) unsure += 1;
    if (state === 'sent' && counted && !moving) {
      const since = o.awbAt || o.shippedAt || o.createdAt;
      const hours = Math.floor((now - new Date(since)) / 3600000);
      notInTransit.push({ name, hours, stuck: hours >= STUCK_HOURS, items: label(), why: o.cancelledAt ? 'Order cancelled: cancel the AWB' : 'AWB created, not picked up' });
    }
    if (state === 'returned' && !oldReturns.has(o.orderId)) {
      // a free item is only added back if it was also taken off: its return date is not known
      for (const l of known) if (!count.opening[l.key]?.at || leftAfter(o, opened[l.key])) back[l.key] += l.qty;
    }
    if (state === 'expected' && known.length) {
      add(expected);
      expectedOrders.push({ name, why: o.cancelledAt ? 'Cancelled after it left' : 'RTO initiated', items: label() });
    }
  }
  const lowBelow = count.lowBelow || LOW_BELOW;
  const rows = ALL.map((i) => {
    const o = count.opening[i.key];
    const base = { key: i.key, name: i.name, free: i.free, today: today[i.key], waiting: waiting[i.key], expected: expected[i.key], red: red[i.key], green: green[i.key] };
    // no opening count yet: show what moved, never a made-up stock
    if (!o) return { ...base, counted: false, warehouse: null, office: null, total: null, left: null, dispatched: sent[i.key], returned: back[i.key], low: false };
    let warehouse = o.warehouse, office = o.office - sent[i.key] + back[i.key];
    for (const m of count.moves || []) {
      if (m.key !== i.key) continue;
      if (m.type === 'transfer') { warehouse -= m.qty; office += m.qty; }
      else if (m.type === 'transfer_back') { warehouse += m.qty; office -= m.qty; }
      else if (m.type.endsWith('_warehouse')) warehouse += m.qty;
      else office += m.qty;
    }
    const total = warehouse + office;
    return { ...base, counted: true, warehouse, office, total, opening: o.warehouse + o.office, left: total - waiting[i.key], dispatched: sent[i.key], returned: back[i.key], low: total < lowBelow };
  });
  notInTransit.sort((a, b) => b.hours - a.hours);
  return {
    lowBelow, stuckHours: STUCK_HOURS, rows, low: rows.filter((r) => r.low).sort((a, b) => a.total - b.total),
    todayOrders, dispatchedOrders: sentOrders, unsure, expectedOrders: expectedOrders.slice(-100).reverse(),
    notInTransit, stuck: notInTransit.filter((n) => n.stuck).length,
    notTracked: [...other].map(([title, qty]) => ({ title, qty })).sort((a, b) => b.qty - a.qty),
  };
}

module.exports = { ITEMS, FREE, ALL, STUCK_HOURS, newOpening, inTransit, LOW_BELOW, MOVE_TYPES, matchItem, newCount, newMove, readTag, stateOf, summarise };
