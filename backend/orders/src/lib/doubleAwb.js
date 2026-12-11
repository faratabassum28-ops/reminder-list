'use strict';
// Finds orders that ended up with MORE THAN ONE AWB. Pure functions (no database, no network) so they can be tested; the script
// backend/double-awb-report.js feeds them with live Shiprocket orders and the saved Order Analytics data.
//
// Three ways an order can end up with two AWBs:
//   twin_orders  Shiprocket holds 2+ orders with the same channel order number (for example one pulled in from Shopify AND one created by the app) and each got its own AWB
//   multi_awb    one Shiprocket order whose shipments carry 2+ different AWBs (courier assigned again / re-shipped)
//   saved_differs  the AWB saved on the dispatch card differs from the one Shipway / Shiprocket holds now (a second AWB was made after the first was saved)
//   shopify_multi  Shopify holds 2+ different tracking numbers for the order

const clean = (v) => (v === undefined || v === null ? '' : String(v).trim());
// "#1874", "1874", "1874-C" -> 1874 / 1874-C : the same order number however the channel wrote it
const channelKey = (v) => clean(v).replace(/^#/, '').toUpperCase();
const IST_MS = 330 * 60000;
function istStamp(v) {
  if (!v) return { text: '', hour: null };
  const t = typeof v === 'number' ? v : Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(String(v)) ? String(v) : String(v).replace(' ', 'T') + '+05:30'); // Shiprocket sends "2026-12-06 09:12:44" in India time
  if (!Number.isFinite(t)) return { text: clean(v), hour: null };
  const d = new Date(t + IST_MS), p = (n) => String(n).padStart(2, '0');
  return { text: `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`, hour: d.getUTCHours() };
}
const shipmentsOf = (o) => (Array.isArray(o && o.shipments) ? o.shipments : o && o.shipments ? [o.shipments] : []).filter(Boolean);
const awbOf = (s) => clean(s && (s.awb || s.awb_code));

// orders = Shiprocket order records ({ id, channel_order_id, status, created_at, shipments: [{ id, awb, courier }] })
function fromShiprocket(orders) {
  const rows = []; const by = new Map();
  for (const o of orders || []) { const k = channelKey(o.channel_order_id); if (k) (by.get(k) || by.set(k, []).get(k)).push(o); }
  for (const [orderId, list] of by) {
    const withAwb = list.filter((o) => shipmentsOf(o).some(awbOf));
    if (list.length > 1 && withAwb.length > 1) {
      for (const o of list) for (const s of shipmentsOf(o).filter(awbOf)) {
        const at = istStamp(o.created_at || o.channel_created_at);
        rows.push({ orderId, kind: 'twin_orders', source: 'Shiprocket', awb: awbOf(s), courier: clean(s.courier || s.courier_name), status: clean(o.status), shiprocketOrderId: clean(o.id), createdAtIST: at.text, hourIST: at.hour, count: withAwb.length });
      }
    }
    for (const o of list) {
      const awbs = [...new Set(shipmentsOf(o).map(awbOf).filter(Boolean))];
      if (awbs.length > 1) for (const s of shipmentsOf(o).filter(awbOf)) {
        const at = istStamp(s.created_at || o.created_at);
        rows.push({ orderId, kind: 'multi_awb', source: 'Shiprocket', awb: awbOf(s), courier: clean(s.courier || s.courier_name), status: clean(o.status), shiprocketOrderId: clean(o.id), createdAtIST: at.text, hourIST: at.hour, count: awbs.length });
      }
    }
  }
  return rows;
}

// desk = [{ orderId, dq: { awb: { awb }, packed: { awb }, provider: { name } } }]   shipments = [{ orderId, awb, provider, carrier }]   shopify = [{ orderId, tracking: [{ number }] }]
function fromLocal({ desk = [], shipments = [], shopify = [] } = {}) {
  const rows = []; const sh = new Map(shipments.map((s) => [String(s.orderId), s]));
  for (const d of desk) {
    const saved = clean(d.dq && d.dq.awb && d.dq.awb.awb) || clean(d.dq && d.dq.packed && d.dq.packed.awb);
    const s = sh.get(String(d.orderId)); const live = clean(s && s.awb);
    if (saved && live && saved.toUpperCase() !== live.toUpperCase()) {
      rows.push({ orderId: String(d.orderId), kind: 'saved_differs', source: 'Dispatch card', awb: saved, courier: clean(d.dq.awb && d.dq.awb.courier), status: 'saved on the card', shiprocketOrderId: '', createdAtIST: istStamp(d.dq.awb && d.dq.awb.at).text, hourIST: istStamp(d.dq.awb && d.dq.awb.at).hour, count: 2 });
      rows.push({ orderId: String(d.orderId), kind: 'saved_differs', source: clean(s.provider || 'shipway') === 'shiprocket' ? 'Shiprocket (now)' : 'Shipway (now)', awb: live, courier: clean(s.carrier), status: clean(s.status), shiprocketOrderId: '', createdAtIST: '', hourIST: null, count: 2 });
    }
  }
  for (const o of shopify) {
    const nums = [...new Set((o.tracking || []).map((t) => clean(t.number)).filter(Boolean))];
    if (nums.length > 1) for (const t of o.tracking.filter((x) => clean(x.number))) rows.push({ orderId: String(o.orderId), kind: 'shopify_multi', source: 'Shopify', awb: clean(t.number), courier: clean(t.company), status: '', shiprocketOrderId: '', createdAtIST: '', hourIST: null, count: nums.length });
  }
  return rows;
}

function summarise(rows) {
  const byKind = {}; const byHour = {};
  const orderIds = new Set(rows.map((r) => r.orderId));
  for (const r of rows) { byKind[r.kind] = (byKind[r.kind] || new Set()).add(r.orderId); }
  for (const r of rows) if (r.hourIST !== null && r.hourIST !== undefined) byHour[r.hourIST] = (byHour[r.hourIST] || 0) + 1;
  return { orders: orderIds.size, rows: rows.length, byKind: Object.fromEntries(Object.entries(byKind).map(([k, v]) => [k, v.size])), byHour };
}

const COLS = ['orderId', 'kind', 'source', 'awb', 'courier', 'status', 'shiprocketOrderId', 'createdAtIST', 'count'];
const cell = (v) => { const s = v === undefined || v === null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const toCsv = (rows) => [COLS.join(','), ...rows.slice().sort((a, b) => String(a.orderId).localeCompare(String(b.orderId), undefined, { numeric: true }) || a.kind.localeCompare(b.kind)).map((r) => COLS.map((c) => cell(r[c])).join(','))].join('\r\n') + '\r\n';

module.exports = { fromShiprocket, fromLocal, summarise, toCsv, channelKey, istStamp };
