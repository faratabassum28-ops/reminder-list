// "-C" partial-payment flow: #1300 is cancelled and replaced by #1300-C, which enters the Dispatch queue by itself. Same in-memory stand-in for the models as deskService.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');

let seq = 0;
const newId = () => (++seq).toString(16).padStart(24, '0');
const nil = (v) => v === undefined || v === null;
const isOps = (c) => c && typeof c === 'object' && !(c instanceof Date) && !Buffer.isBuffer(c) && !Array.isArray(c) && Object.keys(c).some((k) => k.startsWith('$'));
const get = (d, path) => path.split('.').reduce((o, k) => (nil(o) ? undefined : o[k]), d);
const setPath = (d, path, v) => { const ks = path.split('.'); let o = d; ks.slice(0, -1).forEach((k) => { o[k] = o[k] || {}; o = o[k]; }); o[ks.at(-1)] = v; };
const eq = (a, b) => (a instanceof Date && b instanceof Date ? a.getTime() === b.getTime() : nil(a) && nil(b) ? true : a === b);
function cond(v, c) {
  if (c instanceof RegExp) return typeof v === 'string' && c.test(v);
  if (!isOps(c)) return eq(v, c);
  return Object.entries(c).every(([op, x]) => {
    if (op === '$in') return x.some((y) => eq(v, y));
    if (op === '$nin') return !x.some((y) => eq(v, y));
    if (op === '$ne') return !eq(v, x);
    if (op === '$gt') return !nil(v) && v > x;
    if (op === '$gte') return !nil(v) && v >= x;
    if (op === '$lte') return !nil(v) && v <= x;
    if (op === '$lt') return !nil(v) && v < x;
    if (op === '$exists') return x ? v !== undefined : v === undefined;
    throw new Error(`fake: operator ${op} not supported`);
  });
}
const match = (d, f) => Object.entries(f).every(([k, c]) => (k === '$or' ? c.some((x) => match(d, x)) : cond(get(d, k), c)));
const clone = (d) => (d ? structuredClone(d) : d);

class Coll {
  constructor() { this.docs = []; }
  _q(fn) {
    let sortBy = null; let lim = Infinity; let fields = null;
    const q = {
      select(f) { fields = typeof f === 'string' ? f.split(/\s+/).filter(Boolean) : null; return q; },
      sort(s) { sortBy = s; return q; }, limit(n) { lim = n; return q; }, skip() { return q; }, lean() { return q; },
      then(res, rej) {
        try {
          let out = fn();
          if (Array.isArray(out)) {
            if (sortBy) { const [[k, dir]] = Object.entries(sortBy); out = [...out].sort((a, b) => ((get(a, k) > get(b, k)) - (get(a, k) < get(b, k))) * dir); }
            out = out.slice(0, lim).map(clone);
          } else out = clone(out);
          return Promise.resolve(out).then(res, rej);
        } catch (e) { return Promise.reject(e).then(res, rej); }
      },
    };
    return q;
  }
  find(f = {}) { return this._q(() => this.docs.filter((d) => match(d, f))); }
  findOne(f = {}) { return this._q(() => this.docs.find((d) => match(d, f)) || null); }
  findById(id) { return this.findOne({ _id: id }); }
  exists(f) { return this._q(() => (this.docs.find((d) => match(d, f)) ? { _id: 1 } : null)); }
  countDocuments(f = {}) { return Promise.resolve(this.docs.filter((d) => match(d, f)).length); }
  _apply(d, u) {
    if (!Object.keys(u).some((k) => k.startsWith('$'))) u = { $set: u };
    for (const [k, v] of Object.entries(u.$set || {})) setPath(d, k, v);
    for (const k of Object.keys(u.$unset || {})) delete d[k];
    for (const [k, v] of Object.entries(u.$inc || {})) d[k] = (d[k] || 0) + v;
    for (const [k, v] of Object.entries(u.$push || {})) { d[k] = d[k] || []; if (v && v.$each) d[k].push(...v.$each); else d[k].push(v); }
  }
  findOneAndUpdate(f, u, opts = {}) {
    return this._q(() => {
      let d = this.docs.find((x) => match(x, f));
      if (!d && opts.upsert) { d = { _id: newId(), ...Object.fromEntries(Object.entries(f).filter(([, c]) => !isOps(c))) }; this.docs.push(d); }
      if (!d) return null;
      this._apply(d, u); return d;
    });
  }
  updateOne(f, u, opts = {}) {
    let d = this.docs.find((x) => match(x, f)); let upserted = 0;
    if (!d && opts.upsert) { d = { _id: newId(), ...Object.fromEntries(Object.entries(f).filter(([, c]) => !isOps(c))) }; this.docs.push(d); upserted = 1; } // like MongoDB: a missing document is created from the filter
    if (d) this._apply(d, u);
    return Promise.resolve({ matchedCount: d && !upserted ? 1 : 0, modifiedCount: d ? 1 : 0, upsertedCount: upserted });
  }
  updateMany(f, u) { const ds = this.docs.filter((x) => match(x, f)); ds.forEach((d) => this._apply(d, u)); return Promise.resolve({ matchedCount: ds.length }); }
  bulkWrite(ops) { for (const { updateOne: o } of ops) { const d = this.docs.find((x) => match(x, o.filter)); if (d) this._apply(d, o.update); } return Promise.resolve(); }
  aggregate(pipe) { // just what counts() needs: $match, then $group by some fields counting with $sum
    let rows = this.docs;
    for (const st of pipe) {
      if (st.$match) rows = rows.filter((d) => match(d, st.$match));
      if (st.$group) {
        const m = new Map();
        for (const d of rows) { const id = Object.fromEntries(Object.entries(st.$group._id).map(([k, v]) => [k, get(d, String(v).slice(1))])); const key = JSON.stringify(id); const e = m.get(key) || { _id: id, n: 0 }; e.n++; m.set(key, e); }
        rows = [...m.values()];
      }
    }
    return Promise.resolve(rows);
  }
  insertMany(arr) { arr.forEach((a) => this.docs.push({ _id: newId(), rev: 0, ...a })); return Promise.resolve(); }
  deleteOne(f) { const i = this.docs.findIndex((x) => match(x, f)); if (i >= 0) this.docs.splice(i, 1); return Promise.resolve(); }
  deleteMany(f) { this.docs = this.docs.filter((x) => !match(x, f)); return Promise.resolve(); }
  async create(doc) { const d = { _id: newId(), at: new Date(), ...doc }; this.docs.push(d); return clone(d); }
}
const models = Object.fromEntries(['DeskOrder', 'DeskShot', 'DispatchProof', 'ShopifyOrder', 'ShipwayShipment', 'Setting', 'StaffUser'].map((k) => [k, new Coll()]));
const origLoad = Module._load;
let SR_STUB = null; // a stand-in for the Shiprocket client while a test needs one
Module._load = function (req, ...rest) { if (req === 'dotenv') return { config() {} }; if (SR_STUB && req === './shiprocketClient') return SR_STUB; return origLoad.call(this, req, ...rest); };
require.cache[require.resolve('../src/models')] = { id: 'models', filename: require.resolve('../src/models'), loaded: true, exports: models };
const svc = require('../src/services/deskService');

const T0 = new Date('2026-10-19T04:00:00Z');
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1)]);
const photo = { buffer: JPG };
const reset = () => { Object.values(models).forEach((c) => { c.docs = []; }); };
const staff = (name, role, extra = {}) => { const d = { _id: newId(), name, role, active: true, ...extra }; models.StaffUser.docs.push(d); return { id: String(d._id), name, role }; };
const desk = (orderId, extra = {}) => { models.DeskOrder.docs.push({ _id: newId(), orderId, orderAt: T0, stage: 'confirm', fuNo: 1, dueAt: new Date(T0.getTime() + orderId * 1000), rev: 0, log: [], ...extra }); };
const get1 = (id) => models.DeskOrder.docs.find((d) => d.orderId === id);
const setAssign = (body) => svc.saveAssignConfig(body);
const rejects = (p, status, re) => assert.rejects(p, (e) => { assert.equal(e.status, status, e.message); if (re) assert.match(e.message, re); return true; });

const OK = require('../src/lib/orderKey');
const { orderIdFromName, normalizeOrder } = require('../src/lib/shopifyMap');
const D = require('../src/lib/desk');
const user = { id: 'u1', name: 'Asha', role: 'confirmation', roles: ['confirmation'] };
const shopRow = (orderId, extra = {}) => models.ShopifyOrder.docs.push({ _id: newId(), orderId, name: OK.displayName(orderId), createdAt: T0, cancelledAt: null, test: false, total: 1000, financialStatus: 'pending', customer: {}, address: {}, ...extra });
const CONF = D.DEFAULT_CONFIG;

test('names: "#1300-C" gets its own key and never collides with "#1300"', () => {
  assert.equal(orderIdFromName('#1300'), 1300);
  assert.equal(orderIdFromName('MS-1300'), 1300);
  assert.equal(orderIdFromName('#1300-C'), 10001300);
  assert.equal(orderIdFromName('#1300-c'), 10001300);
  assert.equal(orderIdFromName('#1300 - C'), 10001300);
  assert.equal(orderIdFromName('#1300-C2'), 20001300);
  assert.notEqual(orderIdFromName('#1300-C'), orderIdFromName('#1300'));
  assert.equal(orderIdFromName('hello'), null);
  assert.equal(OK.displayName(10001300), '#1300-C'); assert.equal(OK.displayName(1300), '#1300'); assert.equal(OK.displayName(20001300), '#1300-C2');
  assert.equal(OK.channelId(10001300), '1300-C'); assert.equal(OK.channelId(1300), '1300');
  assert.equal(OK.baseOf(10001300), 1300); assert.equal(OK.isReplacement(1300), false); assert.equal(OK.isReplacement(10001300), true);
  assert.equal(OK.replacementIdFor(1300), 10001300); assert.equal(OK.replacementIdFor(10001300, 1), 20001300);
  assert.equal(OK.fromChannel('1300-C'), 10001300); assert.equal(OK.fromChannel('#1300'), 1300); assert.equal(OK.fromChannel('abc'), null);
});

test('Shopify order node "#1300-C" is stored as its own order and remembers what it replaces', () => {
  const node = (name) => ({ id: 'gid://shopify/Order/1', name, createdAt: '2026-10-19T04:00:00Z', lineItems: { nodes: [] }, currentTotalPriceSet: { shopMoney: { amount: '600' } } });
  const a = normalizeOrder(node('#1300')); const b = normalizeOrder(node('#1300-C'));
  assert.equal(a.orderId, 1300); assert.equal(a.replacementOf, null);
  assert.equal(b.orderId, 10001300); assert.equal(b.replacementOf, 1300); assert.equal(b.name, '#1300-C'); assert.equal(b.total, 600);
});

test('a new "-C" order is confirmed on arrival and sits at the first Dispatch step; a normal order still starts in FU1', async () => {
  reset();
  shopRow(1301); shopRow(1300, { cancelledAt: T0 }); shopRow(10001300, { replacementOf: 1300, total: 600 });
  await svc.saveConfig({ startFrom: '2026-10-01' });
  await svc.ingest(new Date('2026-10-19T05:00:00Z'));
  const c = get1(10001300); const n = get1(1301);
  assert.equal(c.stage, 'dispatch'); assert.equal(c.confirmedVia, 'partial_c'); assert.equal(c.confirmedBy, 'System'); assert.ok(c.confirmedAt);
  assert.ok(!c.dq || !c.dq.step || c.dq.step === 'slip'); // missing dq = the Generate label / packing slip step
  assert.equal(c.dueAt, null);
  assert.ok(c.log.some((e) => e.action === 'confirm' && e.via === 'partial_c'));
  assert.equal(n.stage, 'confirm'); assert.equal(n.fuNo, 1);
  assert.match(D.statusLabel(c), /Auto-confirmed \(-C\)/);
});

test('ingesting again does not touch an order the team already moved on', async () => {
  reset();
  shopRow(10001400, { replacementOf: 1400 });
  await svc.saveConfig({ startFrom: '2026-10-01' });
  await svc.ingest(); const before = get1(10001400).log.length;
  get1(10001400).dq = { step: 'manifest' };
  await svc.ingest();
  assert.equal(get1(10001400).dq.step, 'manifest'); assert.equal(get1(10001400).log.length, before);
});

test('partial payment on #1300 takes it out of every queue at once and says what to create in Shopify', async () => {
  reset();
  shopRow(1300, { total: 1000 }); desk(1300);
  const out = await svc.savePartial(user, 1300, { amount: 400, notes: 'UPI', file: { buffer: JPG } });
  const o = get1(1300);
  assert.equal(o.stage, 'cancelled'); assert.equal(o.cancel.replaced, true); assert.match(o.cancel.reason, /replaced by #1300-C/);
  assert.equal(o.partial.amount, 400); assert.equal(o.partial.balance, 600);
  assert.equal(o.replacement.awaiting, true); assert.equal(o.replacement.expectedName, '#1300-C'); assert.equal(o.replacement.expectedTotal, 600);
  assert.match(o.log.at(-1).label, /cancel #1300 in Shopify and create #1300-C for ₹600/);
  assert.deepEqual(out.createNext, { name: '#1300-C', total: 600, original: '#1300' });
  const card = svc.cardOf(o, { name: '#1300', total: 1000, financialStatus: 'pending' }, CONF, null);
  assert.equal(card.refundDue, false); // the money moves to #1300-C, nothing to refund
  assert.equal(card.replacement.awaiting, true);
});

test('the old way is still there behind the switch: partialReplace off sends the same order to Dispatch', async () => {
  reset();
  shopRow(1500, { total: 1000 }); desk(1500);
  await svc.saveConfig({ partialReplace: false });
  await svc.savePartial(user, 1500, { amount: 400, notes: '', file: { buffer: JPG } });
  const o = get1(1500); assert.equal(o.stage, 'dispatch'); assert.equal(o.partial.amount, 400); assert.ok(!o.cancel || !o.cancel.replaced);
  await svc.saveConfig({ partialReplace: true });
});

test('when #1300-C arrives both orders are linked, and #1300 is not flagged as a lost / refunded order', async () => {
  reset();
  shopRow(1300, { total: 1000 }); desk(1300);
  await svc.saveConfig({ startFrom: '2026-10-01' });
  await svc.savePartial(user, 1300, { amount: 400, notes: '', file: { buffer: JPG } });
  models.ShopifyOrder.docs.find((s) => s.orderId === 1300).cancelledAt = new Date(T0.getTime() + 60000); // team cancels #1300 in Shopify...
  shopRow(10001300, { replacementOf: 1300, total: 600 }); // ...and creates #1300-C; the next Shopify sync brings both
  await svc.ingest(new Date(T0.getTime() + 120000));
  const orig = get1(1300); const twin = get1(10001300);
  assert.equal(orig.stage, 'cancelled'); assert.equal(orig.replacement.awaiting, false); assert.equal(orig.replacement.orderId, 10001300); assert.equal(orig.replacement.name, '#1300-C');
  assert.equal(twin.stage, 'dispatch'); assert.equal(twin.replacementOf, 1300); assert.equal(twin.paidEarlier, 400); assert.equal(twin.replacement.orderId, 1300);
  assert.equal(twin.partial, undefined); // the -C order's total is already the balance: nothing is taken off it a second time
  const card = svc.cardOf(twin, { name: '#1300-C', total: 600, financialStatus: 'pending' }, CONF, null);
  assert.equal(card.collect, 600); assert.equal(card.orderName, '#1300-C'); assert.equal(card.paidEarlier, 400); assert.equal(card.replacesName, '#1300');
  await svc.ingest(); assert.equal(get1(1300).log.filter((e) => e.action === 'partial_c_link').length, 1); // linking happens once
});

test('team cancels #1600 in Shopify before marking partial in the website: it is still cancelled as "replaced", not as a lost sale', async () => {
  reset();
  shopRow(1600, { total: 1000 }); desk(1600);
  await svc.saveConfig({ startFrom: '2026-10-01' });
  models.ShopifyOrder.docs.find((s) => s.orderId === 1600).cancelledAt = new Date(T0.getTime() + 60000);
  shopRow(10001600, { replacementOf: 1600, total: 700 });
  await svc.ingest(new Date(T0.getTime() + 120000));
  assert.equal(get1(1600).stage, 'cancelled'); assert.equal(get1(1600).cancel.replaced, true); assert.match(get1(1600).cancel.reason, /replaced by #1600-C/);
});

test('a plain Shopify cancellation is unchanged', async () => {
  reset();
  shopRow(1700); desk(1700);
  await svc.saveConfig({ startFrom: '2026-10-01' });
  models.ShopifyOrder.docs[0].cancelledAt = new Date(T0.getTime() + 60000);
  await svc.ingest();
  assert.equal(get1(1700).cancel.reason, 'Cancelled in Shopify'); assert.ok(!get1(1700).cancel.replaced);
});

test('Overview does not count a replaced original as a second order or as a cancellation', () => {
  const rows = [
    { desk: { orderId: 1300, stage: 'cancelled', cancel: { reason: 'Partial payment: replaced by #1300-C', replaced: true }, partial: { amount: 400, balance: 600 }, log: [{ action: 'partial_paid', by: 'Asha', fu: 'FU1', at: T0 }] }, total: 1000 },
    { desk: { orderId: 10001300, stage: 'dispatch', replacementOf: 1300, log: [] }, total: 600 },
    { desk: { orderId: 1301, stage: 'cancelled', cancel: { reason: 'Other' }, log: [] }, total: 500 },
  ];
  const s = D.overviewStats(rows, T0);
  assert.equal(s.totalOrders, 2); assert.equal(s.stageCount.cancelled, 1); assert.equal(s.stageCount.dispatch, 1);
  assert.equal(s.money.cancelled, 500); assert.equal(s.partialCount, 1); assert.equal(s.money.collected, 400);
  assert.equal(s.agents.find((a) => a.name === 'Asha').partial, 1); // the person who took the partial payment still gets the credit
});

test('a replaced original cannot be restored while its "-C" order is live (no duplicate); it can once the -C order is cancelled', async () => {
  reset();
  const admin = { id: 'a1', name: 'Admin', role: 'admin', roles: ['admin'] };
  shopRow(1800, { total: 1000, cancelledAt: T0 });
  models.DeskOrder.docs.push({ _id: newId(), orderId: 1800, orderAt: T0, stage: 'cancelled', fuNo: 0, rev: 0, log: [], partial: { amount: 400, balance: 600 }, cancel: { reason: 'Partial payment: replaced by #1800-C', replaced: true }, replacement: { awaiting: false, orderId: 10001800, name: '#1800-C', linkedAt: T0 } });
  models.DeskOrder.docs.push({ _id: newId(), orderId: 10001800, orderAt: T0, stage: 'dispatch', fuNo: 0, rev: 0, log: [], replacementOf: 1800 });
  await rejects(svc.act(admin, 1800, 'restore'), 409, /replaced by #1800-C.*still live.*duplicate/);
  assert.equal(get1(1800).stage, 'cancelled');
  get1(10001800).stage = 'cancelled'; // the -C order was a mistake and is cancelled
  const out = await svc.act(admin, 1800, 'restore');
  assert.equal(out.stage, 'confirm');
});


// ---- the Shiprocket way: the website creates #1300-C in Shiprocket itself (partialVia = "shiprocket") ----
const withShiprocket = (replaceWithBalanceOrder) => { const calls = []; SR_STUB = { isConfigured: () => true, replaceWithBalanceOrder: async (...a) => { calls.push(a); return replaceWithBalanceOrder(...a); } }; return calls; };
const partialOn1300 = async (via = 'shiprocket') => {
  reset();
  shopRow(1300, { total: 1000, customer: { name: 'Test Customer', phone: '9999999999' }, address: { name: 'Test Customer', phone: '9999999999', city: 'Hyderabad' }, items: [{ title: 'Test product', quantity: 1, price: 1000 }], paymentGateways: ['Cash on Delivery (COD)'] });
  desk(1300);
  await svc.saveConfig({ startFrom: '2026-10-01', partialVia: via });
  return svc.savePartial(user, 1300, { amount: 400, notes: 'UPI', file: { buffer: JPG } });
};
test.afterEach(() => { SR_STUB = null; });

test('Shiprocket way: #1300-C is made in Shiprocket, #1300 is cancelled there, and #1300-C lands at the packing slip step with nothing done in Shopify', async () => {
  const calls = withShiprocket(async () => ({ ok: true, twinName: '1300-C', newOrderId: '7777', cod: 600, cancelled: true, cancelError: '' }));
  const out = await partialOn1300();
  assert.deepEqual(calls[0].slice(0, 2), [1300, 10001300]);
  assert.deepEqual(calls[0][2], { orderTotal: 1000, paid: 400, phone: '9999999999' });
  assert.equal(out.autoReplace.state, 'done'); assert.equal(out.autoReplace.name, '#1300-C'); assert.equal(out.autoReplace.total, 600); assert.equal(out.autoReplace.cancelError, '');
  const twin = get1(10001300);
  assert.equal(twin.stage, 'dispatch'); assert.equal(twin.confirmedBy, 'System'); assert.equal(twin.confirmedVia, 'partial_c'); assert.equal(twin.replacementOf, 1300); assert.equal(twin.paidEarlier, 400);
  assert.equal(Object.keys((twin.dq && twin.dq.slip) || {}).length, 0, 'no packing slip yet: it waits at the first Dispatch step');
  const row = models.ShopifyOrder.docs.find((x) => x.orderId === 10001300);
  assert.equal(row.total, 600); assert.equal(row.name, '#1300-C'); assert.equal(row.customer.name, 'Test Customer'); assert.equal(row.shopifyId, ''); assert.equal(row.replacementOf, 1300);
  const o = get1(1300);
  assert.equal(o.stage, 'cancelled'); assert.equal(o.cancel.replaced, true); assert.equal(o.replacement.awaiting, false); assert.equal(o.replacement.orderId, 10001300);
  assert.ok(o.log.some((l) => l.action === 'shiprocket_replace' && /#1300-C created in Shiprocket for ₹600.*#1300 cancelled in Shiprocket.*Nothing was done in Shopify/.test(l.label)));
});

test('Shiprocket way: if the original could not be cancelled there, the team is told to cancel it by hand', async () => {
  withShiprocket(async () => ({ ok: true, twinName: '1300-C', newOrderId: '7777', cod: 600, cancelled: false, cancelError: 'Cannot cancel this order' }));
  const out = await partialOn1300();
  assert.equal(out.autoReplace.state, 'done'); assert.equal(out.autoReplace.cancelError, 'Cannot cancel this order');
  assert.ok(get1(1300).log.some((l) => /could NOT be cancelled in Shiprocket \(Cannot cancel this order\): cancel it there by hand/.test(l.label)));
  assert.equal(get1(10001300).stage, 'dispatch');
});

test('Shiprocket way: when Shiprocket will not do it (AWB already made) nothing is created and the Shopify way is still open', async () => {
  withShiprocket(async () => ({ skipped: 'AWB already made', manual: true }));
  const out = await partialOn1300();
  assert.equal(out.autoReplace.state, 'manual'); assert.match(out.autoReplace.reason, /AWB already made/);
  assert.equal(get1(10001300), undefined); assert.equal(models.ShopifyOrder.docs.some((x) => x.orderId === 10001300), false);
  assert.equal(get1(1300).stage, 'cancelled'); assert.equal(get1(1300).replacement.awaiting, true, 'still waiting for the -C order from Shopify');
  assert.deepEqual(out.createNext, { name: '#1300-C', total: 600, original: '#1300' });
});

test('Shiprocket way: an error from Shiprocket never undoes the partial payment, creates nothing here, and is written to the history', async () => {
  withShiprocket(async () => { throw new Error('Shiprocket refused to create 1300-C (HTTP 422): The order id has already been taken. 1300 was not touched.'); });
  const out = await partialOn1300();
  assert.equal(out.autoReplace.state, 'failed'); assert.match(out.autoReplace.reason, /already been taken/);
  assert.equal(get1(1300).partial.amount, 400); assert.equal(get1(1300).stage, 'cancelled'); assert.equal(get1(10001300), undefined);
  assert.ok(get1(1300).log.some((l) => l.action === 'shiprocket_replace_failed'));
});

test('Shiprocket way: a dry run creates nothing in the website either', async () => {
  withShiprocket(async () => ({ dry: true, twinName: '1300-C', wantCod: 600 }));
  const out = await partialOn1300();
  assert.equal(out.autoReplace.state, 'dry'); assert.equal(get1(10001300), undefined);
  assert.ok(get1(1300).log.some((l) => l.action === 'shiprocket_replace_dry'));
});

test('Shiprocket way is off unless chosen: the default setting never calls Shiprocket', async () => {
  const calls = withShiprocket(async () => ({ ok: true }));
  const out = await partialOn1300('shopify');
  assert.equal(calls.length, 0); assert.equal(out.autoReplace, undefined);
  assert.equal(D.DEFAULT_CONFIG.partialVia, 'shopify');
  const c = await svc.saveConfig({ partialVia: 'nonsense' }); assert.equal(c.partialVia, 'shopify');
  const d = await svc.saveConfig({ partialVia: 'shiprocket' }); assert.equal(d.partialVia, 'shiprocket');
});
