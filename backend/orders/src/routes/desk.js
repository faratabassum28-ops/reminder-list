// /api/desk : Shopify Desk (orders, FU queue, pending, dispatch, partial paid, cancelled, overview, settings).
// Every caller must be signed in with their own team login. Admins can do everything; the confirmation team works the
// queues; the packing team marks dispatches. Settings and the Overview are admin-only.
const express = require('express');
const multer = require('multer');
const svc = require('../services/deskService');
const D = require('../lib/desk');
const { staffFromReq } = require('./flow');
const A = require('../lib/staffAuth');

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const httpErr = (status, message) => Object.assign(new Error(message), { status });

const router = express.Router();
router.use(wrap(async (req, res, next) => {
  req.staff = await staffFromReq(req);
  if (!req.staff) return res.status(403).json({ error: 'Your account has no access to Order Analytics.' });
  if (req.staff.mustChangePassword) return res.status(403).json({ error: 'Set your own password first.', code: 'change_password' });
  next();
}));
const need = (...roles) => (req, res, next) => (A.isAdmin(req.staff) || A.hasRole(req.staff, ...roles) ? next() : res.status(403).json({ error: 'Your role cannot do this.' }));
const adminOnly = (req, res, next) => (A.isAdmin(req.staff) ? next() : res.status(403).json({ error: 'Admins only' }));

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024, files: 20 } });
const uploadErr = (next) => (e) => {
  if (!e) return next();
  next(httpErr(400, e.code === 'LIMIT_FILE_SIZE' ? 'A photo is too large (max 8 MB each).' : e.code === 'LIMIT_UNEXPECTED_FILE' || e.code === 'LIMIT_FILE_COUNT' ? 'Add at most 20 photos.' : 'The upload failed. Try again.'));
};
const takeFile = (field) => (req, res, next) => upload.single(field)(req, res, uploadErr(next));
// Several photos in one field (the older single-file field name keeps working). Puts them in req.photos.
const takeFiles = (field, legacy) => (req, res, next) => upload.fields([{ name: field, maxCount: 20 }, { name: legacy, maxCount: 20 }])(req, res, uploadErr((e) => {
  if (e) return next(e);
  req.photos = [...((req.files && req.files[field]) || []), ...((req.files && req.files[legacy]) || [])];
  next();
}));
const orderIdOf = (req) => { const n = Number(req.params.orderId); if (!Number.isInteger(n) || n <= 0) throw httpErr(400, 'Bad order number'); return n; };
const who = (req) => ({ id: req.staff.id, name: req.staff.name, role: req.staff.role, roles: req.staff.roles });

router.get('/counts', wrap(async (req, res) => res.json(await svc.counts())));
// Everyone signed in reads the settings (the screens need the names, hours and cancel reasons). Names come with their defaults so Settings can show what "reset" returns.
router.get('/config', wrap(async (req, res) => res.json({ ...(await svc.getConfig()), labelDefaults: D.DEFAULT_LABELS, labelGroups: D.LABEL_GROUPS })));
router.put('/config', adminOnly, wrap(async (req, res) => res.json({ ...(await svc.saveConfig(req.body || {})), labelDefaults: D.DEFAULT_LABELS, labelGroups: D.LABEL_GROUPS })));
router.get('/overview', adminOnly, wrap(async (req, res) => res.json(await svc.overview(req.query))));
router.get('/funnel', adminOnly, wrap(async (req, res) => res.json(await svc.funnel(req.query))));
// Team performance: what every person did in a window (admin only)
router.get('/team-performance', adminOnly, wrap(async (req, res) => res.json(await require('../services/teamPerfService').report(req.query))));
// Overview for confirmation / packing logins: counts and rates for their own work, no money (see lib/staffView.js)
router.get('/my-overview', need('confirmation', 'packing'), wrap(async (req, res) => res.json(await require('../services/staffOverview').report(req.query, req.staff))));
// ---------------------------------------------------------------- Courier problems: NDR, RTO & returns, weight discrepancy
const cases = () => require('../services/caseService');
const C = require('../lib/cases');
router.get('/cases/counts', wrap(async (req, res) => res.json(await cases().counts())));
router.get('/cases/config', wrap(async (req, res) => res.json(await cases().getConfig())));
router.put('/cases/config', adminOnly, wrap(async (req, res) => res.json(await cases().saveConfig(req.body || {}))));
router.get('/ndr', need('confirmation', 'packing'), wrap(async (req, res) => res.json(await cases().ndrBoard(req.query))));
router.post('/ndr/:orderId/submit', need('confirmation', 'packing'), wrap(async (req, res) => res.json(await cases().ndrSubmit(who(req), orderIdOf(req), { outcome: String((req.body && req.body.outcome) || ''), note: req.body && req.body.note }))));
// ---------------------------------------------------------------- Inventory: product-wise stock, on the way, delivered, RTO check-in
const inventory = () => require('../services/inventoryService');
router.get('/inventory', need('confirmation', 'packing'), wrap(async (req, res) => res.json(await inventory().report(req.query))));
router.get('/inventory/orders', need('confirmation', 'packing'), wrap(async (req, res) => res.json(await inventory().orders(req.query))));
router.get('/inventory/awb', need('confirmation', 'packing'), wrap(async (req, res) => res.json(await inventory().lookup(req.query.q, req.query))));
router.put('/inventory/config', adminOnly, wrap(async (req, res) => res.json(await inventory().saveConfig(req.body || {}))));
router.post('/inventory/:orderId/check', need('confirmation', 'packing'), wrap(async (req, res) => res.json(await inventory().check(who(req), orderIdOf(req), { result: req.body && req.body.result, note: req.body && req.body.note }))));
// Warehouse + office stock: opening count, automatic deduction of dispatched orders, low-stock list
const stock = () => require('../services/stockCountService');
router.get('/stock', need('confirmation', 'packing'), wrap(async (req, res) => res.json(await stock().report())));
router.post('/stock/start', adminOnly, wrap(async (req, res) => res.json(await stock().startCount(who(req), req.body || {}))));
router.post('/stock/opening', need('packing'), wrap(async (req, res) => res.json(await stock().opening(req.body || {}))));
router.post('/stock/move', need('packing'), wrap(async (req, res) => res.json(await stock().move(who(req), req.body || {}))));
router.get('/rto', need('confirmation', 'packing'), wrap(async (req, res) => res.json(await cases().rtoList(req.query))));
router.post('/rto/:orderId/received', need('confirmation', 'packing'), wrap(async (req, res) => res.json(await cases().rtoMark(who(req), orderIdOf(req), { received: !(req.body && req.body.received === false), note: req.body && req.body.note, result: req.body && req.body.result }))));
router.get('/weight', need('packing'), wrap(async (req, res) => res.json(await cases().weightBoard(req.query))));
router.post('/weight', need('packing'), wrap(async (req, res) => res.status(201).json(await cases().weightAdd(who(req), req.body || {}))));
router.post('/weight/import', need('packing'), takeFile('file'), wrap(async (req, res) => {
  const rows = await cases().readSheetFile(req.file);
  const parsed = C.parseWeightRows(rows, { unit: req.body && req.body.unit === 'g' ? 'g' : 'kg' });
  res.json(await cases().weightImport(who(req), parsed, req.file.originalname));
}));
router.post('/weight/:id/submit', need('packing'), wrap(async (req, res) => res.json(await cases().weightSubmit(who(req), req.params.id, req.body || {}))));
router.post('/refresh', wrap(async (req, res) => res.json(await svc.refresh())));

router.get('/analysis', wrap(async (req, res) => res.json(await svc.analysisData(req.query))));
router.get('/analysis.xlsx', wrap(async (req, res) => {
  const { buffer, count } = await svc.analysisSheet(req.query);
  const one = Number(req.query.orderId);
  res.set({
    'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'Content-Disposition': `attachment; filename="${Number.isInteger(one) && one > 0 ? `order-${one}` : 'order-analysis'}.xlsx"`,
    'Content-Length': buffer.length, 'X-Row-Count': String(count), 'Cache-Control': 'no-store',
  });
  res.send(buffer);
}));
router.get('/orders', wrap(async (req, res) => res.json(await svc.ordersList(req.query))));
router.get('/orders/:orderId', wrap(async (req, res) => res.json(await svc.orderDetail(orderIdOf(req)))));
router.get('/queue/:key', wrap(async (req, res) => res.json(await svc.queue(req.params.key, req.query))));
// Confirm queue and Pending orders as boards: one column per follow-up, like the Dispatch queue
router.get('/board/:kind', need('confirmation'), wrap(async (req, res) => res.json(await svc.callBoard(req.params.kind, { ...req.query, viewer: req.staff }))));

// ---------------------------------------------------------------- Who works which order
router.get('/team', wrap(async (req, res) => res.json({ team: await svc.team() })));
router.get('/assign/config', adminOnly, wrap(async (req, res) => res.json(await svc.assignOverview())));
router.put('/assign/config', adminOnly, wrap(async (req, res) => res.json(await svc.saveAssignConfig(req.body || {}))));
router.post('/assign/rebalance', adminOnly, wrap(async (req, res) => res.json(await svc.rebalance(req.staff, (req.body && req.body.slot) || null))));
router.post('/assign/bulk', adminOnly, wrap(async (req, res) => res.json(await svc.assignBulk(req.staff, req.body && req.body.orderIds, (req.body && req.body.userId) || null))));
router.post('/orders/:orderId/assign', need('confirmation', 'packing'), wrap(async (req, res) => res.json(await svc.assignManual(who(req), orderIdOf(req), (req.body && req.body.userId) || null))));

// One endpoint for the one-tap actions. "restore" (undo a cancellation) is for admins and the confirmation team (the people who can open the Cancelled tab); "dispatch" belongs to the packing team.
router.post('/orders/:orderId/action', wrap(async (req, res) => {
  const action = String((req.body && req.body.action) || '');
  const b = req.body || {};
  if (action === 'restore') { if (!A.hasRole(req.staff, 'admin', 'confirmation')) throw httpErr(403, 'Only the confirmation team or an admin can restore a cancelled order.'); }
  else if (action === 'dispatch') { if (!A.hasRole(req.staff, 'admin', 'packing')) throw httpErr(403, 'Your role cannot do this.'); }
  else if (!A.hasRole(req.staff, 'admin', 'confirmation')) throw httpErr(403, 'Your role cannot do this.');
  res.json(await svc.act(who(req), orderIdOf(req), action, b));
}));
router.post('/orders/:orderId/partial', need('confirmation'), takeFile('screenshot'), wrap(async (req, res) => {
  const b = req.body || {};
  res.json(await svc.savePartial(who(req), orderIdOf(req), { amount: b.amount, notes: b.notes, file: req.file }));
}));

// Admin: send every partial-paid order (and any whose last try failed) to Shopify as "paid X, Y remaining". Safe to press again.
// Cancelled-orders sweep (last N days): low-risk orders back to Dispatch, the rest cancelled in Shiprocket + Shopify. A dry run answers at once with the full list;
// a live run takes about a second per order, so it carries on in the background and posts its summary to Slack when it is done.
router.post('/recancel-sweep', adminOnly, wrap(async (req, res) => {
  const sweep = require('../services/recancelSweep');
  const b = req.body || {};
  const opts = { live: b.live === true, days: Number(b.days) || 7 };
  if (sweep.isRunning()) throw httpErr(409, 'A sweep is already running');
  if (!opts.live) return res.json(await sweep.run(opts));
  sweep.runAndReport(opts);
  res.status(202).json({ started: true, note: 'Running in the background. The summary is posted to Slack when it finishes.' });
}));
router.post('/partials/sync-shopify', adminOnly, wrap(async (req, res) => res.json(await svc.syncPartialsToShopify({ limit: 2000 }))));
router.post('/orders/:orderId/partial/sync-shiprocket', need('confirmation'), wrap(async (req, res) => res.json(await require('../services/shopifyPartial').syncDesk(orderIdOf(req)))));
router.post('/orders/:orderId/partial/sync-shopify', need('confirmation'), wrap(async (req, res) => res.json(await require('../services/shopifyPartial').syncDesk(orderIdOf(req)))));

// ---------------------------------------------------------------- Dispatch queue (packing team + admin): Generate label -> order packed -> order handover
router.get('/dispatch/config', wrap(async (req, res) => res.json(await svc.getDispatchConfig())));
// Admin: move held orders whose parcel already shipped / was delivered out of the Hold queue now (it also runs by itself every 15 minutes). { dryRun: true } only reports.
router.post('/dispatch/reconcile-held', adminOnly, wrap(async (req, res) => res.json(await svc.reconcileHeld({ dryRun: !!(req.body && req.body.dryRun), limit: 500 }))));
router.post('/dispatch/track-debug', adminOnly, wrap(async (req, res) => res.json(await svc.trackDebug(req.body && req.body.awbs))));
router.put('/dispatch/config', adminOnly, wrap(async (req, res) => res.json(await svc.saveDispatchConfig(req.body || {}))));
router.get('/dispatch/board', need('packing'), wrap(async (req, res) => res.json(await svc.dispatchBoard({ ...req.query, viewer: req.staff }))));
router.get('/dispatch/:orderId/awb', need('packing'), wrap(async (req, res) => res.json(await svc.liveAwb(orderIdOf(req)))));
router.post('/dispatch/:orderId/slip', need('packing'), wrap(async (req, res) => res.json(await svc.dispatchSlip(who(req), orderIdOf(req), { provider: req.body && req.body.provider, awb: req.body && req.body.awb, courier: req.body && req.body.courier }))));
router.post('/dispatch/:orderId/awb', need('packing'), wrap(async (req, res) => res.json(await svc.dispatchAwb(who(req), orderIdOf(req), { awb: req.body && req.body.awb, courier: req.body && req.body.courier }))));
router.post('/dispatch/check', need('packing'), wrap(async (req, res) => res.json(await svc.dispatchCheck({ provider: req.body && req.body.provider }))));
router.post('/dispatch/:orderId/provider', need('packing'), wrap(async (req, res) => res.json(await svc.dispatchProvider(who(req), orderIdOf(req), { provider: req.body && req.body.provider }))));
router.post('/dispatch/:orderId/hold', need('packing'), wrap(async (req, res) => res.json(await svc.dispatchHold(who(req), orderIdOf(req), { note: req.body && req.body.note }))));
router.post('/dispatch/:orderId/hold-followup', need('packing'), wrap(async (req, res) => res.json(await svc.dispatchHoldFollowUp(who(req), orderIdOf(req), { note: req.body && req.body.note }))));
router.post('/dispatch/:orderId/resume', need('packing'), wrap(async (req, res) => res.json(await svc.dispatchResume(who(req), orderIdOf(req), { note: req.body && req.body.note }))));
router.post('/dispatch/:orderId/cancel', need('packing'), wrap(async (req, res) => res.json(await svc.dispatchCancel(who(req), orderIdOf(req), { reason: req.body && req.body.reason, note: req.body && req.body.note }))));
router.post('/dispatch/:orderId/packed', need('packing'), takeFiles('photos', 'photo'), wrap(async (req, res) => {
  const b = req.body || {};
  res.json(await svc.dispatchPacked(who(req), orderIdOf(req), { files: req.photos }));
}));
router.post('/dispatch/packed-group', need('packing'), takeFiles('photos', 'photo'), wrap(async (req, res) => {
  const b = req.body || {};
  let ids = [];
  try { ids = JSON.parse(b.orderIds); } catch (e) { ids = String(b.orderIds || '').split(','); }
  res.json(await svc.dispatchPackedGroup(who(req), Array.isArray(ids) ? ids : [], { files: req.photos, manifestRef: b.manifestId }));
}));
router.post('/dispatch/shiprocket-manifests', need('packing'), wrap(async (req, res) => res.json(await svc.syncShiprocketManifests(who(req), { force: true }))));
router.post('/dispatch/manifest', need('packing'), wrap(async (req, res) => res.json(await svc.createManifest(who(req), { courier: req.body && req.body.courier, orderIds: req.body && req.body.orderIds, provider: req.body && req.body.provider }))));
router.post('/dispatch/handover', need('packing'), takeFiles('manifests', 'manifest'), wrap(async (req, res) => {
  const b = req.body || {};
  let ids = [];
  try { ids = JSON.parse(b.orderIds); } catch (e) { ids = String(b.orderIds || '').split(','); } // the app sends JSON; a comma list also works
  let refs = [];
  try { refs = JSON.parse(b.manifestIds || '[]'); } catch (e) { refs = String(b.manifestIds || '').split(','); } // several manifests handed over in one go
  res.json(await svc.dispatchHandover(who(req), Array.isArray(ids) ? ids : [], { courier: b.courier, files: req.photos, manifestRef: b.manifestId, manifestRefs: Array.isArray(refs) ? refs : [] }));
}));
router.get('/proofs/:id', wrap(async (req, res) => {
  const p = await svc.proofFile(req.params.id);
  const buf = Buffer.isBuffer(p.data) ? p.data : Buffer.from(p.data.buffer || p.data);
  res.set({ 'Content-Type': p.mime, 'Content-Length': buf.length, 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff', 'Content-Disposition': 'inline' });
  res.send(buf);
}));

// In-transit orders: handed over, tracked through Shipway or Shiprocket (whichever the packing team chose)
router.get('/transit', wrap(async (req, res) => res.json(await svc.transitList(req.query))));
router.post('/transit/refresh', wrap(async (req, res) => res.json(await svc.refreshTransit({ ids: Array.isArray(req.body && req.body.orderIds) ? req.body.orderIds : null, limit: 60 }))));

router.get('/shots/:id', wrap(async (req, res) => {
  const s = await svc.shotFile(req.params.id);
  const buf = Buffer.isBuffer(s.data) ? s.data : Buffer.from(s.data.buffer || s.data); // the driver may hand back a BSON Binary instead of a Buffer
  s.data = buf;
  res.set({ 'Content-Type': s.mime, 'Content-Length': buf.length, 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff', 'Content-Disposition': 'inline' });
  res.send(buf);
}));

module.exports = router;
