// Warehouse + office stock of the zodiac bracelets. Pure rules, no database.
// The count starts at one moment with what is physically in each place. From then on:
//   warehouse = opening - moved to office + received + corrections
//   office    = opening + moved from warehouse + received - dispatched + returns checked in fine + corrections
// Orders are dispatched from the office. Nothing is stored for a dispatch: it is read from the orders each time, so it can
// never be deducted twice.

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

// dispatched / returned: [{ orderId, items: [{ title, variantTitle, quantity }] }] since count.startedAt
function summarise(count, dispatched = [], returned = []) {
  const zero = () => Object.fromEntries(ITEMS.map((i) => [i.key, 0]));
  const out = zero(), back = zero(), other = new Map();
  const add = (orders, into, noteOther) => {
    for (const o of orders) for (const it of o.items || []) {
      const qty = it.quantity == null ? 1 : Number(it.quantity) || 0;
      const key = matchItem(it.title, it.variantTitle);
      if (key) into[key] += qty;
      else if (noteOther && qty) other.set(it.title || 'Unknown product', (other.get(it.title || 'Unknown product') || 0) + qty);
    }
  };
  add(dispatched, out, true);
  add(returned, back, false);
  const lowBelow = count.lowBelow || LOW_BELOW;
  const rows = ITEMS.map((i) => {
    const o = count.opening[i.key] || { warehouse: 0, office: 0 };
    let warehouse = o.warehouse, office = o.office - out[i.key] + back[i.key];
    for (const m of count.moves || []) {
      if (m.key !== i.key) continue;
      if (m.type === 'transfer') { warehouse -= m.qty; office += m.qty; }
      else if (m.type.endsWith('_warehouse')) warehouse += m.qty;
      else office += m.qty;
    }
    const total = warehouse + office;
    return { key: i.key, name: i.name, warehouse, office, total, opening: o.warehouse + o.office, dispatched: out[i.key], returned: back[i.key], low: total < lowBelow };
  });
  return {
    lowBelow, rows, low: rows.filter((r) => r.low).sort((a, b) => a.total - b.total),
    notTracked: [...other].map(([title, qty]) => ({ title, qty })).sort((a, b) => b.qty - a.qty),
  };
}

module.exports = { ITEMS, LOW_BELOW, MOVE_TYPES, matchItem, newCount, newMove, summarise };
