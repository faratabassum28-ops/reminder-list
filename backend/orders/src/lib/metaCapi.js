// Delivered order -> one Meta Conversions API event. Pure: no database, no network.
// Personal details are normalised the way Meta asks and SHA-256 hashed here, so nothing readable ever leaves the server.
const crypto = require('crypto');
const OK = require('./orderKey');

const clean = (v) => (v === undefined || v === null ? '' : String(v).trim());
const sha = (v) => crypto.createHash('sha256').update(v, 'utf8').digest('hex');

const MAX_AGE_MS = 7 * 24 * 3600 * 1000; // Meta rejects the WHOLE request if one event is older than this
const SAFETY_MS = 60 * 60 * 1000; // stay an hour inside the limit

const email = (v) => { const s = clean(v).toLowerCase(); return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s) ? s : ''; };

// Digits only, with the country code. A 10-digit number (or 0 + 10 digits) is treated as Indian; "+..." and "00..." keep their own code.
function phone(v) {
  const raw = clean(v);
  const plus = raw.startsWith('+') || raw.startsWith('00');
  let d = raw.replace(/\D/g, '').replace(/^0+/, '');
  if (!plus && d.length === 10) d = `91${d}`;
  return d.length >= 11 && d.length <= 15 ? d : '';
}

// Lower case, no punctuation, digits or spaces. Letters and vowel marks of every script are kept.
const word = (v) => clean(v).toLowerCase().replace(/[^\p{L}\p{M}]/gu, '');
function names(full) {
  const parts = clean(full).split(/\s+/).map(word).filter(Boolean);
  return { fn: parts[0] || '', ln: parts.length > 1 ? parts[parts.length - 1] : '' };
}
const zip = (v) => clean(v).toLowerCase().replace(/[\s-]/g, '');
function country(v) {
  const s = clean(v).toLowerCase();
  if (s === 'india') return 'in';
  return /^[a-z]{2}$/.test(s) ? s : '';
}

const unique = (list) => [...new Set(list.filter(Boolean))];

function userData(shop) {
  const c = shop.customer || {}; const a = shop.address || {};
  const phones = unique([phone(c.phone), phone(a.phone)]);
  const emails = unique([email(c.email)]);
  const { fn, ln } = names(c.name || a.name);
  const out = {};
  const put = (key, values) => { const l = unique(values); if (l.length) out[key] = l.map(sha); };
  put('em', emails);
  put('ph', phones);
  put('fn', [fn]); put('ln', [ln]);
  put('ct', [word(a.city)]); put('st', [word(a.state)]); put('zp', [zip(a.zip)]); put('country', [country(a.country)]);
  put('external_id', [phones[0] || emails[0]]);
  // Meta's own click and browser ids, when the store saved them on the order. These are sent as they are (never hashed).
  const m = shop.marketing || {};
  const extra = Object.fromEntries((m.extra || []).map((x) => [clean(x.key).toLowerCase(), clean(x.value)]));
  const fbc = extra._fbc || extra.fbc || (m.fbclid && shop.createdAt ? `fb.1.${new Date(shop.createdAt).getTime()}.${m.fbclid}` : '');
  const fbp = extra._fbp || extra.fbp || '';
  if (fbc) out.fbc = fbc;
  if (fbp) out.fbp = fbp;
  return out;
}

// Why a delivered order cannot be sent ('' = it can).
function blocker(shop, shipment, now = new Date()) {
  if (!shop) return 'no_shopify_order';
  if (shop.test) return 'test_order';
  const at = shipment && shipment.statusAt ? new Date(shipment.statusAt).getTime() : NaN;
  if (!Number.isFinite(at)) return 'no_delivery_time';
  if (now.getTime() - at > MAX_AGE_MS - SAFETY_MS) return 'too_old';
  const u = userData(shop);
  if (!u.em && !u.ph) return 'no_phone_or_email';
  return '';
}

// base: for a "#1300-C" balance order, the original #1300 (its total is the full value of the sale; the -C total is only the balance).
function buildEvent({ shop, base, shipment }, { eventName, now = new Date() }) {
  const orderId = OK.baseOf(shop.orderId);
  const sale = base || shop;
  const total = Number(sale.total);
  const at = Math.min(new Date(shipment.statusAt).getTime(), now.getTime()); // a courier clock running ahead must not give a future time
  return {
    event_name: eventName,
    event_time: Math.floor(at / 1000),
    event_id: `delivered-${orderId}`, // the same on every retry, so Meta can drop repeats
    action_source: 'system_generated', // the event comes from the courier's status, not from a browser
    user_data: userData({ ...shop, marketing: (base && base.marketing) || shop.marketing, createdAt: sale.createdAt }),
    custom_data: {
      currency: sale.currency || shop.currency || 'INR',
      value: Number.isFinite(total) && total > 0 ? total : 0,
      order_id: String(orderId),
    },
  };
}

module.exports = { buildEvent, blocker, userData, phone, email, names, country, sha, MAX_AGE_MS, SAFETY_MS };
