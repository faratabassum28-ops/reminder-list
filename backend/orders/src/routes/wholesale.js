// /wholesale : the Wholesale workspace's own screens (overview, customers, orders) and the sheet sync button.
// Only the Wholesale workspace uses these; in the other workspaces they answer 404. Everyone with an Order Analytics login may read;
// pressing "Refresh from sheet" is for admins and the packing team.
const express = require('express');
const cfg = require('../config');
const { WholesaleOrder, WholesaleCustomer, DeskOrder } = require('../models');
const W = require('../lib/wholesale');
const A = require('../lib/staffAuth');
const { staffFromReq } = require('./flow');

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const httpErr = (status, message) => Object.assign(new Error(message), { status });
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const router = express.Router();

router.use(wrap(async (req, res, next) => {
  if (cfg.kind !== 'wholesale') return res.status(404).json({ error: 'Not found' });
  req.staff = await staffFromReq(req);
  if (!req.staff) return res.status(403).json({ error: 'Your account has no access to Order Analytics.' });
  if (req.staff.mustChangePassword) return res.status(403).json({ error: 'Set your own password first.', code: 'change_password' });
  next();
}));

const sync = () => require('../services/wholesaleSync');
const round = (n) => Math.round((Number(n) || 0) * 100) / 100;

// Orders with what the desk says about them (step in the Dispatch queue, hold, dispatched ...)
async function withLive(orders) {
  const desks = await DeskOrder.find({ orderId: { $in: orders.map((o) => o.sheetRow) } }).select('orderId stage dq.step dq.hold dq.awb dispatch').lean();
  const by = new Map(desks.map((d) => [d.orderId, d]));
  return orders.map((o) => {
    const d = by.get(o.sheetRow) || null;
    const live = W.liveStatus(o, d);
    const awb = (d && ((d.dq && d.dq.awb && d.dq.awb.awb) || (d.dispatch && d.dispatch.awb))) || o.awb || '';
    return { sheetRow: o.sheetRow, orderName: `WH-${o.sheetRow}`, slNo: o.slNo, ref: o.ref, name: o.name, customerKey: o.customerKey, address: o.address, pincode: o.pincode, phone: o.phone, amount: o.amount, amountText: o.amountText, piLink: o.piLink, sheetStatus: o.sheetStatus, status: live, awb, feedback: o.feedback, missing: o.missing || [], queued: !!o.queued };
  });
}

router.get('/sync', wrap(async (req, res) => {
  const st = await sync().getStatus();
  res.json({ last: st, running: !!sync().state.running, everyMin: cfg.syncIntervalMin, sheetId: cfg.sheet.id });
}));
router.post('/sync', wrap(async (req, res) => {
  if (!A.isAdmin(req.staff) && !A.hasRole(req.staff, 'packing')) throw httpErr(403, 'Your role cannot do this.');
  res.json(await sync().syncFromSheet('manual'));
}));

// Numbers for the Overview page
router.get('/overview', wrap(async (req, res) => {
  const orders = await WholesaleOrder.find({ removed: { $ne: true } }).sort({ sheetRow: -1 }).lean();
  const live = await withLive(orders);
  const by = {}; let amount = 0;
  for (const o of live) { by[o.status.key] = by[o.status.key] || { count: 0, amount: 0 }; by[o.status.key].count++; by[o.status.key].amount = round(by[o.status.key].amount + o.amount); amount += o.amount; }
  const steps = {};
  for (const o of live.filter((x) => x.status.key === 'queue')) steps[o.status.step] = (steps[o.status.step] || 0) + 1;
  const customers = await WholesaleCustomer.find({}).sort({ totalAmount: -1 }).limit(8).lean();
  const customerCount = await WholesaleCustomer.countDocuments({});
  const feedback = live.filter((o) => o.feedback && o.feedback.length > 3).slice(0, 8).map((o) => ({ sheetRow: o.sheetRow, name: o.name, feedback: o.feedback }));
  res.json({
    totals: { orders: live.length, amount: round(amount), customers: customerCount, average: live.length ? round(amount / live.length) : 0 },
    byStatus: by, queueSteps: steps,
    needsDetails: live.filter((o) => o.status.key === 'incomplete').map((o) => ({ sheetRow: o.sheetRow, name: o.name, missing: o.missing })),
    topCustomers: customers.map((c) => ({ key: c.key, name: c.name, orders: c.orders, totalAmount: c.totalAmount })),
    recent: live.slice(0, 12), feedback,
    sync: await sync().getStatus(),
  });
}));

// The stored customer names (also shown in the sidebar)
router.get('/customers', wrap(async (req, res) => {
  const q = String(req.query.q || '').trim();
  const limit = Math.min(Math.max(Number(req.query.limit) || 500, 1), 1000);
  const filter = q ? { $or: [{ name: new RegExp(esc(q), 'i') }, { phones: new RegExp(esc(q.replace(/\D/g, '') || q)) }] } : {};
  const sort = req.query.sort === 'amount' ? { totalAmount: -1 } : req.query.sort === 'name' ? { name: 1 } : { lastRow: -1 };
  const [list, total] = await Promise.all([WholesaleCustomer.find(filter).sort(sort).limit(limit).lean(), WholesaleCustomer.countDocuments({})]);
  res.json({ total, customers: list.map((c) => ({ key: c.key, name: c.name, phones: c.phones || [], orders: c.orders, totalAmount: c.totalAmount, lastStatus: c.lastStatus || '', firstSeenAt: c.firstSeenAt })) });
}));
router.get('/customers/:key', wrap(async (req, res) => {
  const key = W.customerKey(req.params.key);
  const c = await WholesaleCustomer.findOne({ key }).lean();
  if (!c) throw httpErr(404, 'Customer not found');
  const orders = await WholesaleOrder.find({ customerKey: key, removed: { $ne: true } }).sort({ sheetRow: -1 }).lean();
  res.json({ customer: { key: c.key, name: c.name, phones: c.phones || [], orders: c.orders, totalAmount: c.totalAmount }, orders: await withLive(orders) });
}));

// All orders, newest first, with a search and a status filter
router.get('/orders', wrap(async (req, res) => {
  const q = String(req.query.q || '').trim();
  const filter = { removed: { $ne: true } };
  if (q) {
    const rx = new RegExp(esc(q), 'i');
    filter.$or = [{ name: rx }, { ref: rx }, { awb: rx }, { phone: new RegExp(esc(q.replace(/\D/g, '') || q)) }];
    if (/^(wh-?)?\d{1,6}$/i.test(q)) filter.$or.push({ sheetRow: Number(q.replace(/\D/g, '')) });
  }
  const rows = await WholesaleOrder.find(filter).sort({ sheetRow: -1 }).limit(1000).lean();
  let list = await withLive(rows);
  if (req.query.status) list = list.filter((o) => o.status.key === String(req.query.status));
  res.json({ orders: list.slice(0, 500), count: list.length });
}));

module.exports = router;
