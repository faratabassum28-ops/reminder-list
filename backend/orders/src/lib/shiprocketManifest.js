// Reading Shiprocket's reply to "generate manifest". Pure. Shiprocket answers { status: 1, manifest_url: "https://...pdf" } and does NOT send a manifest id,
// so we make our own reference (SR- plus digits from the PDF link, else the time) to group the orders in Order handover.
// A reply without a manifest_url, or with an error status, means no manifest was created: every order is rejected with Shiprocket's reason.
const clean = (v) => (v === undefined || v === null ? '' : String(v).trim());

function refFrom(url, now) {
  const m = clean(url).match(/(\d{5,})/g);
  if (m && m.length) return `SR-${m[m.length - 1]}`;
  const d = new Date(now); const p = (n) => String(n).padStart(2, '0');
  return `SR-${String(d.getUTCFullYear()).slice(2)}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`;
}

// reply: { status: httpStatus, data } from the client. sent: [{ orderId, shipmentId }]
// -> { manifestId, url, accepted: [orderId], rejected: [{ orderId, reason }], message }
function parseShiprocketManifest(reply, sent, now = new Date()) {
  const d = (reply && reply.data && typeof reply.data === 'object') ? reply.data : {};
  const http = reply && reply.status;
  const url = clean(d.manifest_url || (d.data && d.data.manifest_url));
  const ok = (d.status === 1 || d.status === true || String(d.status).toLowerCase() === 'success' || (http && http < 400 && d.status === undefined)) && !!url;
  let message = ['message', 'msg', 'error'].map((k) => d[k]).find((v) => typeof v === 'string' && v.trim()) || '';
  if (!message && d.errors && typeof d.errors === 'object') message = Object.entries(d.errors).map(([k, v]) => `${k}: ${[].concat(v).join(', ')}`).join('; ');
  message = clean(message);

  const why = new Map(); // per-shipment reasons, when Shiprocket names the shipment
  if (d.errors && typeof d.errors === 'object' && !Array.isArray(d.errors)) {
    for (const [k, v] of Object.entries(d.errors)) {
      const s = sent.find((x) => String(x.shipmentId) === String(k).replace(/\D/g, '') || String(x.orderId) === String(k).replace(/\D/g, ''));
      if (s) why.set(s.orderId, [].concat(v).join(', '));
    }
  }
  const accepted = []; const rejected = [];
  const manifestId = ok ? refFrom(url, now) : null;
  for (const s of sent) {
    if (!ok) rejected.push({ orderId: s.orderId, reason: why.get(s.orderId) || message || 'Shiprocket did not create a manifest' });
    else if (why.has(s.orderId)) rejected.push({ orderId: s.orderId, reason: why.get(s.orderId) });
    else accepted.push(s.orderId);
  }
  return { manifestId, url: ok ? url : '', accepted, rejected, message };
}

// An order that Shiprocket already put on a manifest (made in the Shiprocket panel or by anyone else). Reads the manifest out of an order
// as listed by GET /orders: the shipment may carry manifest_id / manifest_ids / manifest_url under a few names. Pure.
// -> { id, url } or null when the order is not on a manifest (as far as the order itself says).
const MID_KEYS = ['manifest_id', 'manifestId', 'manifest_no', 'manifest_number', 'manifest_ids'];
const MURL_KEYS = ['manifest_url', 'manifestUrl', 'manifest_pdf', 'manifest'];
function manifestFromOrder(order) {
  const o = order || {};
  const sh = Array.isArray(o.shipments) ? o.shipments : (o.shipments && typeof o.shipments === 'object' ? [o.shipments] : []);
  let id = ''; let url = '';
  for (const src of [...sh.slice().reverse(), o]) {
    if (!src || typeof src !== 'object') continue;
    if (!id) for (const k of MID_KEYS) { const v = [].concat(src[k] === undefined ? [] : src[k]).map(clean).filter((x) => x && x !== '0' && x !== 'null')[0]; if (v) { id = v; break; } }
    if (!url) for (const k of MURL_KEYS) { const v = clean(src[k]); if (/^https?:\/\//i.test(v)) { url = v; break; } }
  }
  if (id) return { id: /^SR-/i.test(id) ? id : `SR-${id}`, url };
  if (url) return { id: refFrom(url, new Date()), url };
  return null;
}

// Reply of "print manifest" (POST /manifests/print) for orders that are already manifested: { manifest_url }. The same link comes back for orders on the
// same manifest, so the digits in the link make the same reference every time. No link (or an error) means "not on a manifest yet". Pure.
function parseManifestPrint(reply) {
  const d = (reply && reply.data && typeof reply.data === 'object') ? reply.data : {};
  const url = clean(d.manifest_url || (d.data && d.data.manifest_url));
  if (!url || (reply && reply.status >= 400)) return null;
  if (!/\d{5,}/.test(url)) return { id: '', url }; // a link without a number cannot be told apart from another manifest: never group on it
  return { id: refFrom(url, new Date()), url };
}

module.exports = { parseShiprocketManifest, refFrom, manifestFromOrder, parseManifestPrint };
