// Wholesale orders: pure helpers that turn the rows of the Wholesale Google Sheet into orders and customers.
// No database, no network, so every rule can be unit-tested.
//
// The sheet ("Wholesale orders", tab Sheet1) has one row per order. Row 1 is a title, row 2 the headers:
//   Sl.No | Order ID /PI No | Name | Address | Pincode | Phone No. | Amount | Order PI link | Status | AWB | Feedback
// An order is keyed by its ROW NUMBER in the sheet (the app needs one whole number per order; Sl.No repeats and is often empty).
// Do not insert rows above existing orders: append new orders at the bottom.

const ZERO_WIDTH = /[\u200B-\u200D\u2060\uFEFF\u202A-\u202E]/g;
const clean = (v) => String(v === undefined || v === null ? '' : v).replace(ZERO_WIDTH, '').replace(/\r/g, '').trim();
const oneLine = (v) => clean(v).replace(/\s*\n+\s*/g, ', ').replace(/\s{2,}/g, ' ').replace(/,\s*,/g, ',');

// "13323+827" -> 14150, "1200 ( for shipping label)" -> 1200, "₹ 4,267" -> 4267, "" -> 0
function parseAmount(v) {
  const s = clean(v).replace(/,/g, '');
  const m = s.match(/^(?:₹|rs\.?|inr)?\s*(\d+(?:\.\d+)?(?:\s*\+\s*\d+(?:\.\d+)?)*)/i);
  if (!m) return 0;
  const n = m[1].split('+').reduce((t, x) => t + Number(x), 0);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

// First usable mobile number in the cell: "94313 53817", "+91 80081 90122", "8299153658/ 9305007219" -> ten digits. A name typed in the cell -> ''.
function parsePhone(v) {
  for (const token of clean(v).split(/[\/,;\n]| or /i)) {
    const d = token.replace(/\D/g, '');
    if (d.length >= 10) return d.slice(-10);
  }
  return '';
}

const parsePincode = (v) => { const m = clean(v).match(/\b\d{6}\b/); return m ? m[0] : ''; };

// The name is how a customer is stored: "Neena Ji" and "neena  ji" are the same person.
const customerKey = (name) => clean(name).toLowerCase().replace(/\s+/g, ' ').replace(/[\s.,;:-]+$/, '');

// What the sheet's Status column says, in one of a few words.
//   open       : blank, or anything that is not finished yet (Pending, Confirmed, Packing ...)  -> belongs in the Dispatch queue
//   dispatched : handed to the courier                         delivered : reached the customer
//   cancelled  : cancelled / returned (RTO)
function statusKind(v) {
  const s = clean(v).toLowerCase();
  if (!s) return 'open';
  if (/deliver/.test(s)) return 'delivered';
  if (/dispatch|shipped|in transit|handed/.test(s)) return 'dispatched';
  if (/cancel|rto|return/.test(s)) return 'cancelled';
  return 'open';
}

// Header cell -> which field it holds. Typos in the sheet ("Frrdback") still match.
function fieldOfHeader(h) {
  const s = clean(h).toLowerCase();
  if (!s) return null;
  if (/link/.test(s)) return 'piLink';
  if (/^sl/.test(s) || /^s\.?\s*no/.test(s)) return 'slNo';
  if (/order\s*id|pi\s*no|^order\b/.test(s)) return 'ref';
  if (/^name|customer|party/.test(s)) return 'name';
  if (/address/.test(s)) return 'address';
  if (/pin/.test(s)) return 'pincode';
  if (/phone|mobile|contact|whatsapp/.test(s)) return 'phone';
  if (/amount|total|value|price/.test(s)) return 'amount';
  if (/status/.test(s)) return 'status';
  if (/awb|tracking/.test(s)) return 'awb';
  if (/f\w{0,3}d?b\w*|feed|remark|note|comment/.test(s)) return 'feedback';
  return null;
}

// rows: array of arrays as read from the sheet. Finds the header row itself (the first rows hold a title), then returns
// { headerRow, entries: [...] }. Every entry carries `sheetRow` (1-based, as shown in Google Sheets).
function parseRows(rows) {
  const list = Array.isArray(rows) ? rows : [];
  let headerAt = -1; let cols = null;
  for (let i = 0; i < Math.min(list.length, 10); i++) {
    const map = {};
    (list[i] || []).forEach((h, c) => { const f = fieldOfHeader(h); if (f && map[f] === undefined) map[f] = c; });
    if (map.name !== undefined && map.amount !== undefined) { headerAt = i; cols = map; break; }
  }
  if (headerAt < 0) throw Object.assign(new Error('This tab does not look like the Wholesale sheet: no "Name" and "Amount" columns in its first rows. Open the Wholesale orders tab, copy its link from the address bar and save it again.'), { status: 400 });
  const cell = (r, f) => (cols[f] === undefined ? '' : (r || [])[cols[f]]);
  const entries = [];
  for (let i = headerAt + 1; i < list.length; i++) {
    const r = list[i] || [];
    const name = oneLine(cell(r, 'name'));
    const amountText = clean(cell(r, 'amount'));
    if (!name && !amountText) continue; // empty row
    if (!name) continue; // an amount with nobody to send it to cannot be worked
    const address = oneLine(cell(r, 'address'));
    const addrUsable = address.replace(/[-–—\s.]/g, '') !== '';
    const phoneCell = cell(r, 'phone');
    const e = {
      sheetRow: i + 1,
      slNo: clean(cell(r, 'slNo')),
      ref: clean(cell(r, 'ref')),
      name,
      customerKey: customerKey(name),
      address: addrUsable ? address : '',
      pincode: parsePincode(cell(r, 'pincode')) || parsePincode(address),
      phone: parsePhone(phoneCell),
      amountText,
      amount: parseAmount(amountText),
      piLink: clean(cell(r, 'piLink')),
      sheetStatus: clean(cell(r, 'status')),
      statusKind: statusKind(cell(r, 'status')),
      awb: clean(cell(r, 'awb')),
      feedback: clean(cell(r, 'feedback')),
    };
    e.missing = missingOf(e);
    e.queueable = e.statusKind === 'open' && e.missing.length === 0;
    entries.push(e);
  }
  return { headerRow: headerAt + 1, entries };
}

// What a row still needs before the packing team can work it (shown to the team; the row joins the queue once it is complete).
function missingOf(e) {
  const out = [];
  if (!(e.amount > 0)) out.push('amount');
  if (!e.address) out.push('address');
  return out;
}

// Which Wholesale entries join the Dispatch queue now: open + complete + not there yet.
const toQueue = (entries, alreadyQueued = new Set()) => entries.filter((e) => e.queueable && !alreadyQueued.has(e.sheetRow));

// The order as the Dispatch board expects it (same shape as a Shopify order document). Wholesale orders are prepaid by proforma invoice.
function shopDoc(e, now = new Date()) {
  const name = e.name;
  return {
    orderId: e.sheetRow, shopifyId: '', name: `WH-${e.sheetRow}`, createdAt: now, updatedAt: now, syncedAt: now, cancelledAt: null, test: false,
    financialStatus: 'paid', fulfillmentStatus: '', paymentGateways: ['Wholesale (proforma invoice)'], currency: 'INR',
    subtotal: e.amount, shipping: 0, discounts: 0, total: e.amount,
    note: [e.ref ? `Order ID / PI no: ${e.ref}` : '', e.piLink ? `PI: ${e.piLink}` : ''].filter(Boolean).join(' · '),
    tags: ['wholesale'],
    customer: { name, email: '', phone: e.phone },
    address: { name, line1: e.address, line2: '', city: '', state: '', zip: e.pincode, country: 'India', phone: e.phone },
    items: [{ title: 'Wholesale order', variantTitle: e.ref || '', sku: '', quantity: 1, orderedQuantity: 1, price: e.amount }],
    itemsSummary: ['Wholesale order', e.ref ? `(${e.ref})` : '', e.piLink ? `· PI: ${e.piLink}` : ''].filter(Boolean).join(' '),
    marketing: { sourceGroup: 'Wholesale', extra: [] },
  };
}

// A new Dispatch-queue entry: confirmed on arrival (the customer already paid against the PI), waiting at the first step (Generate label).
function deskDoc(e, now = new Date()) {
  return {
    orderId: e.sheetRow, orderAt: now, stage: 'dispatch', fuNo: 0, dueAt: null,
    confirmedAt: now, confirmedAtFu: 'Wholesale', confirmedBy: 'Wholesale sheet', confirmedVia: 'wholesale',
    log: [
      { at: now, by: 'System', byId: 'system', action: 'enter_queue', stage: 'dispatch', fu: '', label: `Wholesale order from the sheet (row ${e.sheetRow}): entered the Dispatch queue`, via: 'wholesale' },
      { at: new Date(now.getTime() + 1), by: 'System', byId: 'system', action: 'confirm', stage: 'dispatch', fu: '', label: 'Confirmed automatically (wholesale orders are paid against a proforma invoice)', via: 'wholesale' },
    ],
  };
}

// What the Wholesale screens call an order, from the sheet status and the desk (when the order is in or past the queue).
function liveStatus(order, desk) {
  if (desk) {
    if (desk.stage === 'dispatched') return { key: 'dispatched', label: 'Dispatched' };
    if (desk.stage === 'cancelled') return { key: 'cancelled', label: 'Cancelled' };
    if (desk.stage === 'dispatch') {
      const step = desk.dq && desk.dq.step ? desk.dq.step : 'slip';
      if (desk.dq && desk.dq.hold && desk.dq.hold.at) return { key: 'hold', label: 'On hold' };
      return { key: 'queue', label: 'In Dispatch queue', step };
    }
  }
  if (order.statusKind === 'delivered') return { key: 'delivered', label: 'Delivered' };
  if (order.statusKind === 'dispatched') return { key: 'dispatched', label: 'Dispatched' };
  if (order.statusKind === 'cancelled') return { key: 'cancelled', label: 'Cancelled' };
  if (order.missing && order.missing.length) return { key: 'incomplete', label: `Needs ${order.missing.join(' + ')}` };
  return { key: 'new', label: 'New' };
}

module.exports = { clean, parseAmount, parsePhone, parsePincode, customerKey, statusKind, fieldOfHeader, parseRows, missingOf, toQueue, shopDoc, deskDoc, liveStatus };
