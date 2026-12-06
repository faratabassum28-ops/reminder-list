// Shiprocket API client (https://apidocs.shiprocket.in). No database in here, so it can be tested with a fake fetch.
// Login: POST /v1/external/auth/login {email, password} -> token (valid about 10 days). The email and password are those of a Shiprocket API USER
// (Shiprocket > Settings > API > Add New API User), which must differ from the main Shiprocket login. Every other call sends "Authorization: Bearer <token>".
const cfg = require('../config');

const TIMEOUT_MS = 30000;
const TOKEN_LIFE_MS = 9 * 24 * 3600 * 1000; // Shiprocket tokens last 10 days: renew a day early
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clean = (v) => (v === undefined || v === null ? '' : String(v).trim());
const bare = (v) => clean(v).replace(/^#/, '');
const OK = require('../lib/orderKey');
const chan = (orderId) => bare(OK.channelId(orderId)); // our key -> the name Shiprocket knows the order by: 1300, or 1300-C for a partial-payment replacement

class ShiprocketError extends Error {
  constructor(message, { status, code } = {}) { super(message); this.name = 'ShiprocketError'; this.status = status; this.code = code; }
}

const isMock = () => process.env.SHIPROCKET_MOCK === '1';
const isConfigured = () => isMock() || !!(cfg.shiprocket.email && cfg.shiprocket.password);

let token = null; let tokenAt = 0; let loginInFlight = null;
const forgetToken = () => { token = null; tokenAt = 0; };

async function rawFetch(method, path, { query, body, auth = true, once = false, what = 'manifest' } = {}) {
  const { apiBase } = cfg.shiprocket;
  const qs = query ? `?${new URLSearchParams(query).toString()}` : '';
  const url = `${apiBase}/v1/external/${path}${qs}`;
  const headers = { Accept: 'application/json' };
  if (auth) headers.Authorization = `Bearer ${await login()}`;
  const opts = { method, headers };
  if (body !== undefined) { headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
  let lastErr;
  for (let attempt = 0; attempt < (once ? 1 : 3); attempt++) {
    let res;
    try { res = await fetch(url, { ...opts, signal: AbortSignal.timeout(TIMEOUT_MS) }); }
    catch (e) { lastErr = new ShiprocketError(`Could not reach Shiprocket: ${e.message}${once ? `. Shiprocket may have created the ${what} anyway: check Shiprocket before trying again.` : ''}`); if (once) throw lastErr; await sleep(1000 * (attempt + 1)); continue; }
    if (res.status === 429 || res.status >= 500) { lastErr = new ShiprocketError(`Shiprocket is busy (HTTP ${res.status})${once ? `. Shiprocket may have created the ${what} anyway: check Shiprocket before trying again.` : ''}`, { status: res.status }); if (once) throw lastErr; await sleep(2000 * (attempt + 1)); continue; }
    let raw = ''; let data = null;
    if (typeof res.text === 'function') { raw = await res.text().catch(() => ''); try { data = JSON.parse(raw); } catch { data = null; } }
    else data = await res.json().catch(() => null);
    if (res.status === 401 && auth) { forgetToken(); throw new ShiprocketError('Shiprocket rejected the saved login token. Try again; if it keeps happening, check SHIPROCKET_EMAIL and SHIPROCKET_PASSWORD.', { status: 401, code: 'auth' }); }
    return { status: res.status, data, raw };
  }
  throw lastErr || new ShiprocketError('Shiprocket request failed');
}

const detailOf = (d, raw) => {
  const m = d && (d.message || d.msg || d.error);
  if (typeof m === 'string' && m) return m;
  if (d && d.errors && typeof d.errors === 'object') return Object.entries(d.errors).map(([k, v]) => `${k}: ${[].concat(v).join(', ')}`).join('; ');
  return clean(raw).replace(/\s+/g, ' ').slice(0, 160);
};

async function login() {
  if (!isConfigured()) throw new ShiprocketError('Shiprocket is not set up yet. Add SHIPROCKET_EMAIL and SHIPROCKET_PASSWORD on the server.', { status: 400, code: 'not_configured' });
  if (isMock()) return 'mock-token';
  if (token && Date.now() - tokenAt < TOKEN_LIFE_MS) return token;
  if (loginInFlight) return loginInFlight; // several lookups starting together share one login
  loginInFlight = (async () => {
    const { email, password } = cfg.shiprocket;
    const r = await rawFetch('POST', 'auth/login', { body: { email, password }, auth: false });
    if (r.status === 403 || r.status === 401 || !r.data || !r.data.token) {
      throw new ShiprocketError(`Shiprocket rejected the login (HTTP ${r.status}). Shiprocket said: ${detailOf(r.data, r.raw) || 'nothing'}. Use the email and password of a Shiprocket API user (Settings > API > Add New API User), not your main login.`, { status: r.status === 403 ? 401 : r.status, code: 'auth' });
    }
    token = r.data.token; tokenAt = Date.now();
    return token;
  })().finally(() => { loginInFlight = null; });
  return loginInFlight;
}

const call = (method, path, opts = {}) => rawFetch(method, path, opts);

async function authenticate() {
  if (isMock()) return { ok: true, mock: true };
  forgetToken();
  await login();
  return { ok: true };
}

// ---------------------------------------------------------------------------- mock (local testing without an account)
// Orders whose number ends in 4 or 9 have no shipment yet; the rest get an AWB. Manifests are accepted except for orders ending in 7.
const mockOrder = (id) => {
  const n = Number(bare(id));
  if (!Number.isFinite(n) || /[49]$/.test(String(n))) return null;
  return { id: 700000 + n, channel_order_id: String(n), status: 'PICKUP SCHEDULED', shipments: [{ id: 800000 + n, awb: `SRMOCK${n}`, courier: 'Delhivery Surface' }] };
};

// -> { found: true, id, response: { order, track } } | { found: false, message }. Throws ShiprocketError for login, network and server problems.
async function getOrderShipment(orderId) {
  if (isMock()) { const o = mockOrder(orderId); return o ? { found: true, id: String(orderId), response: { order: o, track: null } } : { found: false, message: 'In Shiprocket, but no AWB yet (demo)' }; }
  const want = chan(orderId);
  const r = await call('GET', 'orders', { query: { search: want, per_page: '25' } });
  if (r.status === 401) throw new ShiprocketError('Shiprocket rejected the login', { status: 401, code: 'auth' });
  if (!r.data) throw new ShiprocketError(`Shiprocket sent an unreadable reply (HTTP ${r.status}): ${detailOf(r.data, r.raw) || 'empty'}`, { status: r.status });
  const list = Array.isArray(r.data.data) ? r.data.data : [];
  let hit = list.find((x) => bare(x.channel_order_id) === want); // never trust the search: accept only the exact channel order id
  if (!hit) { try { hit = (await recentOrders(SCAN_PAGES * 100, { pages: SCAN_PAGES })).find((x) => bare(x.channel_order_id) === want); } catch (e) { if (e.code === 'auth') throw e; } } // search missed it: look through the newest orders
  if (!hit) return { found: false, message: detailOf(r.data, r.raw) && !list.length && r.status >= 400 ? detailOf(r.data, r.raw) : 'Order not found in Shiprocket' };
  // The track call is richer (status text, scans, weights). If it fails we still have the list status.
  let track = null;
  const sh = Array.isArray(hit.shipments) ? hit.shipments.filter((s) => s && (s.awb || s.awb_code)).pop() : hit.shipments && (hit.shipments.awb || hit.shipments.awb_code) ? hit.shipments : null;
  const awb = clean(sh && (sh.awb || sh.awb_code));
  if (awb) {
    try { const t = await call('GET', `courier/track/awb/${encodeURIComponent(awb)}`); if (t.status < 400 && t.data && t.data.tracking_data) track = t.data.tracking_data; }
    catch (e) { if (e.code === 'auth') throw e; }
  }
  return { found: true, id: bare(hit.channel_order_id), response: { order: hit, track } };
}


// Track one AWB directly -> Shiprocket's "tracking_data", or null when it has no scans for that AWB. This does not depend on the order search, so an
// order handed over weeks ago (outside the newest-orders window) can still be followed. Auth problems are thrown; anything else is null.
async function trackByAwb(awb) {
  const a = clean(awb);
  if (!a) return null;
  if (isMock()) return { track_status: 1, shipment_status: 18, shipment_track: [{ current_status: 'In Transit', courier_name: 'Delhivery Surface', awb_code: a }], shipment_track_activities: [{ date: new Date().toISOString().slice(0, 19).replace('T', ' '), 'sr-status-label': 'IN TRANSIT' }] };
  const t = await call('GET', `courier/track/awb/${encodeURIComponent(a)}`);
  if (t.status === 401) throw new ShiprocketError('Shiprocket rejected the login', { status: 401, code: 'auth' });
  const td = t.status < 400 && t.data && t.data.tracking_data;
  return td && Array.isArray(td.shipment_track) && td.shipment_track.length ? td : null;
}

// The newest orders Shiprocket holds, as a plain list. Used by the Settings test (to show what Shiprocket really has) and as a fallback when the
// search call does not find an order: one list is fetched and kept for 2 minutes, so many "not found" lookups do not each cost a call.
const mockRecent = () => [3001, 3000, 2999].map((n) => ({ id: 700000 + n, channel_order_id: String(n), status: 'PICKUP SCHEDULED', shipments: [{ id: 800000 + n, awb: `SRMOCK${n}`, courier: 'Delhivery Surface' }] }));
let recentCache = { at: 0, pages: 0, list: [] };
// pages of 100, newest first, stopping early when a page comes back short. Kept for 2 minutes per depth, so many "not found" lookups share one scan.
async function recentOrders(limit = 100, { fresh = false, pages } = {}) {
  if (isMock()) return mockRecent();
  const want = pages || Math.max(1, Math.ceil(limit / 100));
  if (!fresh && recentCache.pages >= want && recentCache.list.length && Date.now() - recentCache.at < 2 * 60000) return recentCache.list;
  const all = [];
  for (let page = 1; page <= want; page++) {
    const r = await call('GET', 'orders', { query: { per_page: '100', page: String(page), sort: 'DESC', sort_by: 'created_at' } });
    if (r.status === 401) throw new ShiprocketError('Shiprocket rejected the login', { status: 401, code: 'auth' });
    const list = r.data && Array.isArray(r.data.data) ? r.data.data : [];
    all.push(...list);
    if (list.length < 100) break;
  }
  recentCache = { at: Date.now(), pages: want, list: all };
  return all;
}
const SCAN_PAGES = 6; // up to 600 of the newest orders

// Everything Shiprocket says about one order number, step by step, for the Settings "Look up an order" box.
async function diagnoseOrder(orderId) {
  const want = chan(orderId);
  const out = { orderId: want, search: null, scan: null, order: null, hint: '' };
  if (isMock()) { const o = mockOrder(want); out.search = { http: 200, returned: o ? 1 : 0, ids: o ? [want] : [], exact: !!o }; out.scan = { seen: 3, newest: '3001', oldest: '2999', found: !!o }; out.order = o ? simple(o) : null; out.hint = o ? '' : 'Demo mode: orders ending in 4 or 9 have no AWB.'; return out; }
  const r = await call('GET', 'orders', { query: { search: want, per_page: '25' } });
  const sl = r.data && Array.isArray(r.data.data) ? r.data.data : [];
  const hitS = sl.find((x) => bare(x.channel_order_id) === want);
  out.search = { http: r.status, returned: sl.length, ids: sl.slice(0, 5).map((x) => bare(x.channel_order_id)), exact: !!hitS };
  let hit = hitS;
  if (!hit) {
    const list = await recentOrders(SCAN_PAGES * 100, { fresh: true, pages: SCAN_PAGES });
    hit = list.find((x) => bare(x.channel_order_id) === want);
    const ids = list.map((x) => bare(x.channel_order_id));
    out.scan = { seen: list.length, newest: ids[0] || '', oldest: ids[ids.length - 1] || '', found: !!hit };
  }
  out.order = hit ? simple(hit) : null;
  if (!hit) out.hint = out.scan && out.scan.seen >= SCAN_PAGES * 100
    ? `Not in the newest ${out.scan.seen} Shiprocket orders (they run from ${out.scan.newest} down to ${out.scan.oldest}). This order is older than that, or was never sent to Shiprocket.`
    : `Not found among the ${out.scan ? out.scan.seen : 0} orders Shiprocket holds. This order is not in Shiprocket under that number.`;
  else if (/cancel/i.test(out.order.status)) out.hint = 'This order is CANCELLED in Shiprocket, so it will never get an AWB. Cancel it here too, or reopen it in Shiprocket.';
  else if (!out.order.awb) out.hint = 'The order is in Shiprocket but has no AWB yet. Create the shipment there (add weight and size, choose a courier), then try again.';
  return out;
}
const simple = (o) => { const sh = Array.isArray(o.shipments) ? o.shipments.filter((x) => x && (x.awb || x.awb_code)).pop() : o.shipments && (o.shipments.awb || o.shipments.awb_code) ? o.shipments : null; return { channelOrderId: clean(o.channel_order_id), shiprocketId: clean(o.id), status: clean(o.status), awb: clean(sh && (sh.awb || sh.awb_code)), courier: clean(sh && sh.courier), rtoFields: require('../lib/rtoRisk').diagnose(o) }; };

// Ask Shiprocket to assign a courier to an order that is in Shiprocket but has no AWB yet (status NEW). Assigning a courier is what creates the AWB, and it
// uses wallet balance, so it is only called when the packing team presses "Generate label done" and never repeated automatically.
// -> { assigned: true, awb, courier, already? } | { assigned: false, message }. Login and network problems are thrown.
// Shiprocket puts the reason for a refused assignment in different places (awb_assign_error, message, error_message...) next to a lot of counters.
// Walk the whole answer for text under a key that sounds like an error; if there is none, show the answer itself so the reason is never hidden.
function assignReason(d, raw) {
  const found = [];
  const walk = (v, key, depth) => {
    if (depth > 6 || v == null) return;
    if (typeof v === 'string') { if (/error|message|msg|reason|detail|status_text|remark|rmk/i.test(key) && v.trim() && !found.includes(v.trim())) found.push(v.trim()); return; }
    if (Array.isArray(v)) { v.forEach((x) => walk(x, key, depth + 1)); return; }
    if (typeof v === 'object') Object.entries(v).forEach(([k, x]) => walk(x, k, depth + 1));
  };
  walk(d, '', 0);
  if (found.length) return found.join(' | ');
  const text = clean(raw).replace(/\s+/g, ' ');
  return text ? `no reason was given. Shiprocket answered: ${text.slice(0, 1500)}` : '';
}

const assigning = new Map(); // orderId -> promise, so a double tap does not book two couriers
function assignAwb(orderId) {
  const key = chan(orderId);
  if (assigning.has(key)) return assigning.get(key);
  const p = doAssign(orderId).finally(() => assigning.delete(key));
  assigning.set(key, p);
  return p;
}
async function doAssign(orderId) {
  if (isMock()) { const o = mockOrder(orderId); return o ? { assigned: true, already: true, awb: o.shipments[0].awb, courier: o.shipments[0].courier } : { assigned: true, awb: `SRNEW${bare(orderId)}`, courier: 'Delhivery Surface (demo)' }; }
  const g = await getOrderShipment(orderId);
  if (!g.found) return { assigned: false, message: g.message || 'The order is not in Shiprocket.' };
  const order = g.response.order; const s = simple(order);
  if (s.awb) return { assigned: true, already: true, awb: s.awb, courier: s.courier };
  if (/cancel/i.test(s.status)) return { assigned: false, message: 'The order is CANCELLED in Shiprocket, so it cannot get an AWB.' };
  const list = Array.isArray(order.shipments) ? order.shipments : order.shipments ? [order.shipments] : [];
  const ship = list.filter((x) => x && x.id).pop();
  if (!ship) return { assigned: false, message: 'Shiprocket has no shipment for this order yet. Open it in Shiprocket and click Ship Now.' };
  // One attempt with one courier (or with none: Shiprocket then picks by the account's own rules).
  const attempt = async (courierId) => {
    const body = { shipment_id: Number(ship.id) };
    if (courierId) body.courier_id = Number(courierId);
    const r = await call('POST', 'courier/assign/awb', { body, once: true, what: 'shipment' });
    const d = r.data || {};
    const inner = d.response && d.response.data ? d.response.data : {};
    const awb = clean(inner.awb_code || inner.awb);
    if (r.status < 400 && awb) return { ok: true, awb, courier: clean(inner.courier_name) };
    console.warn(`[shiprocket] courier/assign/awb order ${bare(orderId)} shipment ${ship.id} courier ${courierId || 'auto'}: HTTP ${r.status} ${clean(r.raw).slice(0, 2000)}`);
    return { ok: false, why: assignReason(d, r.raw) || `HTTP ${r.status}` };
  };
  const first = await attempt(cfg.shiprocket.courierId);
  if (first.ok) return { assigned: true, awb: first.awb, courier: first.courier };
  const failures = [`${cfg.shiprocket.courierId ? `Courier ${cfg.shiprocket.courierId}` : 'Shiprocket\'s first choice'}: ${first.why}`];
  // A courier can refuse one particular parcel (for example "restricted based on historical delivery outcomes" for COD to some customers or pincodes).
  // Shiprocket does not move on by itself, so try the other couriers that serve this order, best first. Nothing is charged for a refused attempt, and the first one that works stops the loop.
  if (!cfg.shiprocket.courierId) {
    let others = [];
    try { others = await serviceableCouriers(order.id); } catch (e) { failures.push(`could not list other couriers: ${e.message}`); }
    for (const c of others.slice(0, MAX_COURIER_TRIES)) {
      const t = await attempt(c.id);
      if (t.ok) return { assigned: true, awb: t.awb, courier: t.courier || c.name };
      failures.push(`${c.name || `Courier ${c.id}`}: ${t.why}`);
    }
  }
  return { assigned: false, message: `Shiprocket could not assign any courier. ${failures.join(' | ').slice(0, 1200)}. Check the weight, package size, pickup address and wallet balance in Shiprocket.` };
}

const MAX_COURIER_TRIES = 5;
// Couriers that can take this Shiprocket order, Shiprocket's recommended one first, then cheapest first. -> [{ id, name }]
// ---------------------------------------------------------------------------- partial payment: lower the COD amount
// A customer paid part of a COD order up front, so the courier must only collect the balance. Shiprocket's COD amount is the order total, so we add the
// amount already paid to the order's discount and let the total drop to (order total - paid). Only for orders that have NO AWB yet (after the AWB, edit it in Shiprocket by hand).
// SHIPROCKET_PARTIAL_SYNC: unset = off, "dry" = build the update and return it WITHOUT sending, "live" = send it. Safe to repeat: it compares Shiprocket's total with the wanted balance first.
const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;
const num = (...v) => { for (const x of v) { const n = Number(x); if (x !== undefined && x !== null && x !== '' && Number.isFinite(n)) return n; } return 0; };
const syncMode = () => String(process.env.SHIPROCKET_PARTIAL_SYNC || '').trim().toLowerCase();

const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const p2 = (n) => String(n).padStart(2, '0');
// Shiprocket wants "YYYY-MM-DD HH:mm"; its own order view may give "5 Dec 2026".
function srDate(v) {
  const t = clean(v);
  let m = t.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?/);
  if (m) return `${m[1]}-${m[2]}-${m[3]} ${m[4] || '00'}:${m[5] || '00'}`;
  m = t.match(/^(\d{1,2})\s+([A-Za-z]{3})[a-z]*\.?,?\s+(\d{4})(?:\s+(\d{1,2}):(\d{2}))?/);
  if (m && MON[m[2].toLowerCase()]) return `${m[3]}-${p2(MON[m[2].toLowerCase()])}-${p2(m[1])} ${p2(m[4] || 0)}:${p2(m[5] || 0)}`;
  return '';
}
// Shiprocket's order view hides the phone as xxxxxxxxxx. Use it only if it is a real number, else the number we hold from Shopify.
const realPhone = (...v) => { for (const x of v) { const d = clean(x).replace(/\D/g, ''); if (d.length >= 10) return d.slice(-10); } return ''; };
// The update call wants the pickup location's NAME (nickname, e.g. "work"), but the order view only gives the address.
async function pickupName(d) {
  const forced = clean(process.env.SHIPROCKET_PICKUP_LOCATION);
  if (forced) return forced;
  const r = await call('GET', 'settings/company/pickup');
  const list = r.data && r.data.data && Array.isArray(r.data.data.shipping_address) ? r.data.data.shipping_address : [];
  const text = `${clean(d.pickup_location)} ${JSON.stringify(d.pickup_address_detail || '')}`;
  const pid = d.pickup_address_detail && (d.pickup_address_detail.id || d.pickup_address_detail.pickup_id);
  const m = list.find((x) => pid && String(x.id) === String(pid)) || list.find((x) => x.address && text.includes(clean(x.address).slice(0, 25))) || (list.length === 1 ? list[0] : null);
  const name = clean(m && m.pickup_location);
  if (!name) throw new ShiprocketError(`Could not tell which Shiprocket pickup location this order uses${list.length ? ` (yours: ${list.map((x) => x.pickup_location).join(', ')})` : ''}. Set SHIPROCKET_PICKUP_LOCATION on the server to the pickup name, for example work.`);
  return name;
}

async function setCodBalance(channelOrderId, { orderTotal, paid, phone }) {
  const mode = syncMode();
  if (mode !== 'dry' && mode !== 'live') return { skipped: 'off', note: 'Set SHIPROCKET_PARTIAL_SYNC to dry or live to update Shiprocket' };
  const want = r2(Number(orderTotal) - Number(paid));
  if (!(Number(orderTotal) > 0) || !(Number(paid) > 0) || want < 0) return { skipped: 'bad amounts' };
  const found = await getOrderShipment(channelOrderId);
  if (!found.found) return { skipped: 'not in Shiprocket yet' };
  const hit = found.response.order;
  if (/cancel/i.test(clean(hit.status))) return { skipped: 'cancelled in Shiprocket' };
  const info = simple(hit);
  if (info.awb) return { skipped: 'AWB already made', manual: true, wantCod: want };
  const sh = await call('GET', `orders/show/${encodeURIComponent(clean(hit.id))}`);
  if (sh.status === 401) throw new ShiprocketError('Shiprocket rejected the login', { status: 401, code: 'auth' });
  const d = sh.data && (sh.data.data || sh.data);
  if (sh.status >= 400 || !d || typeof d !== 'object') throw new ShiprocketError(`Could not read the order from Shiprocket (HTTP ${sh.status}): ${detailOf(sh.data, sh.raw) || 'empty'}`, { status: sh.status });
  const pm = clean(d.payment_method || hit.payment_method);
  if (!/cod|cash/i.test(pm)) return { skipped: `payment method is ${pm || 'unknown'}, not COD` };
  const current = num(d.total, hit.total);
  if (Math.abs(current - want) < 1) return { ok: true, unchanged: true, cod: current };
  const extra = r2(current - want);
  if (extra <= 0) return { skipped: `Shiprocket total ${current} is already below the balance ${want}` };
  const items = (Array.isArray(d.products) ? d.products : Array.isArray(d.order_items) ? d.order_items : []).map((p) => ({ name: clean(p.name || p.product_name), sku: clean(p.sku || p.channel_sku || p.name), units: num(p.quantity, p.units, 1), selling_price: num(p.selling_price, p.price), discount: num(p.discount, 0), tax: num(p.tax, 0), hsn: p.hsn || '' }));
  const sd = Array.isArray(d.shipments) ? d.shipments[0] : d.shipments;
  const subTotal = num(d.sub_total, items.reduce((x, i) => x + i.selling_price * i.units, 0));
  const oldDiscount = num(d.total_discount, d.discount);
  const ship = num(d.shipping_charges); const gift = num(d.giftwrap_charges); let trans = num(d.transaction_charges);
  const hidden = r2(current - (subTotal - oldDiscount + ship + gift + trans)); // charges Shiprocket counts in the total but does not list (for example the COD charge)
  if (hidden > 0) trans = r2(trans + hidden);
  const payload = {
    order_id: clean(d.channel_order_id || hit.channel_order_id), shipment_id: sd && sd.id ? sd.id : undefined,
    order_date: srDate(d.order_date || d.created_at || hit.created_at),
    pickup_location: await pickupName(d),
    billing_customer_name: clean(d.billing_customer_name || d.customer_name), billing_last_name: clean(d.billing_last_name || ''),
    billing_address: clean(d.billing_address || d.customer_address), billing_address_2: clean(d.billing_address_2 || d.customer_address_2 || ''),
    billing_city: clean(d.billing_city || d.customer_city), billing_pincode: clean(d.billing_pincode || d.customer_pincode), billing_state: clean(d.billing_state || d.customer_state),
    billing_country: clean(d.billing_country || d.customer_country || 'India'), billing_email: clean(d.billing_email || d.customer_email),
    billing_phone: realPhone(d.billing_phone, d.customer_phone, phone),
    shipping_is_billing: true, order_items: items, payment_method: 'COD',
    shipping_charges: ship, giftwrap_charges: gift, transaction_charges: trans,
    total_discount: r2(oldDiscount + extra), sub_total: subTotal,
    length: num(d.length, sd && sd.length, 10), breadth: num(d.breadth, sd && sd.breadth, 10), height: num(d.height, sd && sd.height, 10), weight: num(d.weight, sd && sd.weight, 0.5),
  };
  const newTotal = r2(payload.sub_total - payload.total_discount + payload.shipping_charges + payload.giftwrap_charges + payload.transaction_charges);
  if (Math.abs(newTotal - want) >= 1) throw new ShiprocketError(`The update would make the COD amount Rs ${newTotal} instead of Rs ${want}, so it was not sent. Check the order's charges in Shiprocket.`);
  const need = ['order_id', 'order_date', 'pickup_location', 'billing_customer_name', 'billing_address', 'billing_city', 'billing_pincode', 'billing_state', 'billing_phone'].filter((k) => !payload[k]);
  if (need.length || !items.length) throw new ShiprocketError(`Shiprocket did not give these order details, so the COD update was not sent: ${[...need, ...(items.length ? [] : ['order items'])].join(', ')}`);
  if (mode === 'dry') return { dry: true, currentCod: current, wantCod: want, newTotal, payload };
  // Shiprocket's update call wants ITS OWN order id (the number in the order's Shiprocket link), not the Shopify order number. Try that first, then the channel number.
  const tries = [clean(d.id || hit.id), payload.order_id].filter((x, i, a) => x && a.indexOf(x) === i);
  let lastMsg = ''; let lastStatus = 0;
  for (const oid of tries) {
    const u = await call('POST', 'orders/update/adhoc', { body: { ...payload, order_id: /^\d+$/.test(oid) ? Number(oid) : oid }, once: true, what: 'update' });
    const failed = u.status >= 400 || (u.data && u.data.status_code && Number(u.data.status_code) >= 400);
    if (!failed) return { ok: true, cod: want, was: current, usedId: oid };
    lastMsg = detailOf(u.data, u.raw) || 'no reason given'; lastStatus = u.status;
    if (!/exist|not found/i.test(lastMsg)) break; // a different problem: another id will not help
  }
  throw new ShiprocketError(`Shiprocket refused the COD update (HTTP ${lastStatus}): ${lastMsg}. Tried order id ${tries.join(' then ')}.`, { status: lastStatus });
}

// ---- PARTIAL PAYMENT, THE SHIPROCKET WAY: the "-C" balance order is made in Shiprocket itself, so nothing is done in Shopify ----
// #1300 had Rs 400 paid up front. We (1) CREATE "1300-C" in Shiprocket: a copy of #1300 (same customer, address, items, pickup, size) whose COD amount is only
// the balance, then (2) CANCEL #1300 in Shiprocket. Create first, cancel second: if anything fails before the new order exists, #1300 is untouched and the
// customer is never left without an order. Safe to repeat: if "1300-C" already exists it is not created twice.
// The COD amount in Shiprocket is sub_total - total_discount + shipping + giftwrap + transaction charges, and the API does not work it out for us, so the paid
// amount goes into total_discount (same maths as setCodBalance above) and the result is checked against the balance BEFORE anything is sent.
// Same switch as setCodBalance: SHIPROCKET_PARTIAL_SYNC unset = off, "dry" = work it all out and return it WITHOUT sending, "live" = send it.
// Only for an order that is still a COD order with NO AWB yet. After an AWB exists the shipment has to be handled in Shiprocket by hand.
const nowIst = () => {
  const p = {}; new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date()).forEach((x) => { p[x.type] = x.value; });
  return `${p.year}-${p.month}-${p.day} ${p.hour === '24' ? '00' : p.hour}:${p.minute}`; // Shiprocket wants "YYYY-MM-DD HH:mm"; the new order is dated now
};
const failedReply = (r) => r.status >= 400 || (r.data && r.data.status_code && Number(r.data.status_code) >= 400);

async function replaceWithBalanceOrder(orderId, twinId, { orderTotal, paid, phone = '' } = {}) {
  const mode = syncMode();
  if (mode !== 'dry' && mode !== 'live') return { skipped: 'off', note: 'Set SHIPROCKET_PARTIAL_SYNC to dry or live to let this app create the balance order in Shiprocket' };
  const want = r2(Number(orderTotal) - Number(paid));
  if (!(Number(orderTotal) > 0) || !(Number(paid) > 0) || !(want > 0)) return { skipped: 'bad amounts' };
  const twinName = chan(twinId); const origName = chan(orderId);
  if (isMock()) return mode === 'dry' ? { dry: true, mock: true, twinName, wantCod: want } : { ok: true, mock: true, twinName, cod: want, newOrderId: `MOCK-${twinName}`, cancelled: true }; // demo mode: no network
  const orig = await getOrderShipment(orderId);
  if (!orig.found) return { skipped: 'not in Shiprocket yet' };
  const hit = orig.response.order;
  const origCancelled = /cancel/i.test(clean(hit.status));
  const info = simple(hit);
  const cancelOriginal = async () => { // -> { cancelled, cancelError }
    try {
      const c = await call('POST', 'orders/cancel', { body: { ids: [/^\d+$/.test(clean(hit.id)) ? Number(hit.id) : hit.id] }, once: true, what: 'cancellation' });
      return failedReply(c) ? { cancelled: false, cancelError: detailOf(c.data, c.raw) || `HTTP ${c.status}` } : { cancelled: true, cancelError: '' };
    } catch (e) { if (e.code === 'auth') throw e; return { cancelled: false, cancelError: e.message }; }
  };
  const twin = await getOrderShipment(twinId);
  if (twin.found) { // an earlier try already made it: never make it twice, just finish the cancel of the original if that was missed
    const newOrderId = clean(twin.response.order.id);
    if (origCancelled || info.awb || mode !== 'live') return { ok: true, unchanged: true, twinName, newOrderId, cod: want, cancelled: origCancelled, dry: mode === 'dry' || undefined };
    return { ok: true, unchanged: true, twinName, newOrderId, cod: want, ...(await cancelOriginal()) };
  }
  if (origCancelled) return { skipped: `${origName} is already cancelled in Shiprocket` };
  if (info.awb) return { skipped: 'AWB already made', manual: true, wantCod: want };
  const sh = await call('GET', `orders/show/${encodeURIComponent(clean(hit.id))}`);
  if (sh.status === 401) throw new ShiprocketError('Shiprocket rejected the login', { status: 401, code: 'auth' });
  const d = sh.data && (sh.data.data || sh.data);
  if (sh.status >= 400 || !d || typeof d !== 'object') throw new ShiprocketError(`Could not read ${origName} from Shiprocket (HTTP ${sh.status}): ${detailOf(sh.data, sh.raw) || 'empty'}. Nothing was changed.`, { status: sh.status });
  const pm = clean(d.payment_method || hit.payment_method);
  if (!/cod|cash/i.test(pm)) return { skipped: `payment method is ${pm || 'unknown'}, not COD` };
  const current = num(d.total, hit.total);
  const extra = r2(current - want);
  if (extra < 0) return { skipped: `Shiprocket total ${current} is already below the balance ${want}` };
  const items = (Array.isArray(d.products) ? d.products : Array.isArray(d.order_items) ? d.order_items : []).map((p) => ({ name: clean(p.name || p.product_name), sku: clean(p.sku || p.channel_sku || p.name), units: num(p.quantity, p.units, 1), selling_price: num(p.selling_price, p.price), discount: num(p.discount, 0), tax: num(p.tax, 0), hsn: p.hsn || '' }));
  const sd = Array.isArray(d.shipments) ? d.shipments[0] : d.shipments;
  const subTotal = num(d.sub_total, items.reduce((x, i) => x + i.selling_price * i.units, 0));
  const oldDiscount = num(d.total_discount, d.discount);
  const ship = num(d.shipping_charges); const gift = num(d.giftwrap_charges); let trans = num(d.transaction_charges);
  const hidden = r2(current - (subTotal - oldDiscount + ship + gift + trans)); // charges Shiprocket counts in the total but does not list (for example the COD charge)
  if (hidden > 0) trans = r2(trans + hidden);
  const payload = {
    order_id: twinName, order_date: nowIst(),
    pickup_location: await pickupName(d),
    comment: `Balance order of ${origName}: Rs ${r2(paid)} was already paid, collect Rs ${want}`,
    billing_customer_name: clean(d.billing_customer_name || d.customer_name), billing_last_name: clean(d.billing_last_name || ''),
    billing_address: clean(d.billing_address || d.customer_address), billing_address_2: clean(d.billing_address_2 || d.customer_address_2 || ''),
    billing_city: clean(d.billing_city || d.customer_city), billing_pincode: clean(d.billing_pincode || d.customer_pincode), billing_state: clean(d.billing_state || d.customer_state),
    billing_country: clean(d.billing_country || d.customer_country || 'India'), billing_email: clean(d.billing_email || d.customer_email),
    billing_phone: realPhone(d.billing_phone, d.customer_phone, phone),
    shipping_is_billing: true, order_items: items, payment_method: 'COD',
    shipping_charges: ship, giftwrap_charges: gift, transaction_charges: trans,
    total_discount: r2(oldDiscount + extra), sub_total: subTotal,
    length: num(d.length, sd && sd.length, 10), breadth: num(d.breadth, sd && sd.breadth, 10), height: num(d.height, sd && sd.height, 10), weight: num(d.weight, sd && sd.weight, 0.5),
  };
  const newTotal = r2(payload.sub_total - payload.total_discount + payload.shipping_charges + payload.giftwrap_charges + payload.transaction_charges);
  if (Math.abs(newTotal - want) >= 1) throw new ShiprocketError(`${twinName} would collect Rs ${newTotal} instead of Rs ${want}, so nothing was created. Check the order's charges in Shiprocket.`);
  const need = ['order_id', 'order_date', 'pickup_location', 'billing_customer_name', 'billing_address', 'billing_city', 'billing_pincode', 'billing_state', 'billing_phone'].filter((k) => !payload[k]);
  if (need.length || !items.length) throw new ShiprocketError(`Shiprocket did not give these order details, so ${twinName} was not created: ${[...need, ...(items.length ? [] : ['order items'])].join(', ')}`);
  if (mode === 'dry') return { dry: true, twinName, currentCod: current, wantCod: want, newTotal, create: payload, cancel: { ids: [hit.id] } };
  const cr = await call('POST', 'orders/create/adhoc', { body: payload, once: true, what: 'order' });
  if (failedReply(cr)) throw new ShiprocketError(`Shiprocket refused to create ${twinName} (HTTP ${cr.status}): ${detailOf(cr.data, cr.raw) || 'no reason given'}. ${origName} was not touched.`, { status: cr.status });
  const newOrderId = clean(cr.data && (cr.data.order_id || (cr.data.data && cr.data.data.order_id)));
  if (!newOrderId) throw new ShiprocketError(`Shiprocket answered but did not send an order id, so it is not certain ${twinName} was created. Check Shiprocket before trying again. ${origName} was not cancelled.`);
  return { ok: true, twinName, newOrderId, cod: want, was: current, ...(await cancelOriginal()) };
}

async function serviceableCouriers(shiprocketOrderId) {
  const r = await call('GET', 'courier/serviceability/', { query: { order_id: shiprocketOrderId } });
  const data = (r.data && r.data.data) || {};
  const list = Array.isArray(data.available_courier_companies) ? data.available_courier_companies : [];
  const rec = Number(data.recommended_courier_company_id) || 0;
  const rate = (c) => Number(c.rate ?? c.freight_charge ?? Infinity) || Infinity;
  return list
    .filter((c) => c && c.courier_company_id && !c.blocked)
    .sort((x, y) => (Number(y.courier_company_id) === rec) - (Number(x.courier_company_id) === rec) || rate(x) - rate(y))
    .map((c) => ({ id: Number(c.courier_company_id), name: clean(c.courier_name) }));
}

// Create ONE manifest for these shipments (Shiprocket shipment ids). Shiprocket answers with a PDF link and no manifest id,
// lib/shiprocketManifest.js reads the reply. Never retried automatically: creating a manifest is not safe to repeat.
async function createManifest({ shipmentIds }) {
  if (isMock()) {
    const bad = shipmentIds.filter((s) => /7$/.test(String(s)));
    return { status: 200, data: { status: 1, manifest_url: `https://mock.shiprocket.local/manifest/MOCK${Date.now().toString(36).toUpperCase()}.pdf`, ...(bad.length ? { errors: Object.fromEntries(bad.map((b) => [b, ['Pickup address is not serviceable for this courier (demo)']])) } : {}) } };
  }
  const r = await call('POST', 'manifests/generate', { body: { shipment_id: shipmentIds.map(Number) }, once: true });
  return { status: r.status, data: r.data, raw: r.raw };
}

// Ask Shiprocket to schedule the pickup for these shipments. Shiprocket only makes a manifest for shipments whose pickup is already
// scheduled, so this is the step that usually has to come first. Not retried automatically (a second call could book a second pickup).
async function generatePickup({ shipmentIds }) {
  if (isMock()) return { status: 200, data: { pickup_status: 1, response: { pickup_scheduled_date: new Date().toISOString().slice(0, 10), data: 'Pickup Scheduled (demo)' } } };
  const r = await call('POST', 'courier/generate/pickup', { body: { shipment_id: shipmentIds.map(Number) }, once: true });
  return { status: r.status, data: r.data, raw: r.raw };
}

// Ask Shiprocket for the PDF of the manifest these Shiprocket ORDER ids are on. Read-only: it never creates anything. A reply with a manifest_url means
// the manifest exists; an error means it does not (yet). Used to notice a manifest the team created inside Shiprocket.
async function printManifest({ orderIds }) {
  if (isMock()) return { status: 200, data: { manifest_url: `https://mock.shiprocket.local/manifest/MOCK${orderIds[0]}.pdf` } };
  const r = await call('POST', 'manifests/print', { body: { order_ids: orderIds.map(Number) } });
  return { status: r.status, data: r.data, raw: r.raw };
}


async function cancelAwbs(awbs) {
  const list = [...new Set((awbs || []).map((a) => String(a).trim()).filter(Boolean))];
  if (!list.length) return { cancelled: false, message: 'No AWB given' };
  if (isMock()) return { cancelled: true, message: 'Cancelled (demo)' };
  const r = await call('POST', 'orders/cancel/shipment/awbs', { body: { awbs: list }, once: true, what: 'AWB cancellation' });
  if (r.status === 401) throw new ShiprocketError('Shiprocket rejected the login', { status: 401, code: 'auth' });
  return failedReply(r) ? { cancelled: false, message: detailOf(r.data, r.raw) || ('HTTP ' + r.status) } : { cancelled: true, message: detailOf(r.data, r.raw) || 'Cancelled' };
}
// Cancel one order in Shiprocket by our order key (the order's channel id, e.g. 1300). Used when the desk auto-cancels an order nobody answered for.
// -> { cancelled: true } | { already: true } | { notFound: true } | { moving: true } | { cancelled: false, message }. Throws only for login problems (code 'auth') and network errors.
async function cancelOrder(orderId) {
  if (isMock()) return { cancelled: true, message: 'Cancelled (demo)' };
  const found = await getOrderShipment(orderId);
  if (!found.found) return { notFound: true, message: found.message };
  const hit = found.response.order;
  const status = clean(hit.status);
  if (/cancel/i.test(status)) return { already: true, message: 'Already cancelled in Shiprocket' };
  if (/(\brto\b|return|deliver|in[\s-]?transit|out for|picked[\s-]?up|\blost\b)/i.test(status)) return { cancelled: false, moving: true, message: `Shiprocket shows it as "${status}", so it cannot be cancelled there` };
  const r = await call('POST', 'orders/cancel', { body: { ids: [/^\d+$/.test(clean(hit.id)) ? Number(hit.id) : hit.id] }, once: true, what: 'cancellation' });
  if (r.status === 401) throw new ShiprocketError('Shiprocket rejected the login', { status: 401, code: 'auth' });
  return failedReply(r) ? { cancelled: false, message: detailOf(r.data, r.raw) || `HTTP ${r.status}` } : { cancelled: true, message: detailOf(r.data, r.raw) || 'Cancelled' };
}
module.exports = { cancelOrder, cancelAwbs, ShiprocketError, isConfigured, isMock, authenticate, getOrderShipment, assignAwb, trackByAwb, createManifest, generatePickup, printManifest, recentOrders, diagnoseOrder, setCodBalance, replaceWithBalanceOrder, simple, _reset: () => { forgetToken(); recentCache = { at: 0, pages: 0, list: [] }; } };

