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


// ---------------------------------------------------------------------------- manifests made IN Shiprocket
// The team creates the manifest inside Shiprocket (Shiprocket > Orders > Pickups & Manifests). This app does not create it: it READS Shiprocket and,
// as soon as the order's shipment is on a manifest, moves the card from "Schedule pickup / Manifest" to "Order packed". Pure: no network, no database.
//
// manifestSeen(status) answers from Shiprocket's own status text:
//   'yes'    the shipment is past the manifest already (manifest generated, out for pickup, picked up, in transit ...): a manifest must exist
//   'check'  pickup is scheduled: the manifest may or may not be generated yet, so ask Shiprocket to print it (a printed link means it exists)
//   'no'     not manifested (new, ready to ship, no AWB) or dead (cancelled, RTO, lost): leave the card where it is
const { fmtDate } = require('./istTime');

function manifestSeen(status) {
  const t = clean(status);
  if (!t) return 'no';
  if (/cancel|rto|return(ed)? to origin|\blost\b|destroyed|undeliver|pickup (error|exception|failed)/i.test(t)) return 'no';
  if (/manifest(ed)?\s*(generated|created|done)?|picked[\s-]?up|out for pickup|in[\s-]?transit|shipped|out for delivery|delivered|reached|handed over|handover|dispatched/i.test(t) && !/not\s+manifest|manifest\s+(not|pending|failed)/i.test(t)) return 'yes';
  if (/pickup (scheduled|generated|queued|booked|requested)|pickup_scheduled|pickup scheduled/i.test(t)) return 'check';
  return 'no';
}

// What the order record itself says. Shiprocket can report manifest_generated / manifest_id on the order while "print manifest" returns an empty link.
// -> { generated, id }. A cancelled, returned or lost shipment never counts.
function manifestOnOrder(order, status) {
  const o = order || {};
  const all = [o, ...[].concat(o.shipments || [])].filter(Boolean);
  const dead = /cancel|rto|return(ed)? to origin|\blost\b|destroyed|pickup (error|exception|failed)/i.test(clean(status));
  const hit = all.find((x) => x.manifest_generated === true || x.manifest_generated === 1 || clean(x.manifest_generated) === '1');
  if (dead || !hit) return { generated: false, id: '' };
  return { generated: true, id: clean(hit.manifest_id || all.map((x) => x.manifest_id).find(Boolean)) };
}

// Shiprocket's reply to "print manifest": { manifest_url } when one exists, an error text when it does not.
function parsePrintReply(reply) {
  const d = (reply && reply.data && typeof reply.data === 'object') ? reply.data : {};
  const url = clean(d.manifest_url || (d.data && d.data.manifest_url));
  const http = reply && reply.status;
  return { exists: !!url && (!http || http < 400), url: !!url && (!http || http < 400) ? url : '' };
}

const slug = (c) => clean(c).toUpperCase().replace(/[^A-Z0-9]+/g, '').slice(0, 10) || 'COURIER';
function pickupDay(raw, now) {
  const s = clean(raw);
  let m = s.match(/(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1].slice(2)}${m[2]}${m[3]}`;
  m = s.match(/(\d{2})[-/](\d{2})[-/](\d{4})/);
  if (m) return `${m[3].slice(2)}${m[2]}${m[1]}`;
  return fmtDate(now).replace(/-/g, '').slice(2);
}
// The reference that groups Shiprocket orders at Order handover: one pickup day + one courier = one manifest, the way Shiprocket groups them.
const groupRef = (courier, pickupDate, now = new Date()) => `SR-${pickupDay(pickupDate, now)}-${slug(courier)}`;

module.exports = { parseShiprocketManifest, refFrom, manifestOnOrder, manifestSeen, parsePrintReply, groupRef };
