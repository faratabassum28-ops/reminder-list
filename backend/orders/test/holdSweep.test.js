// Runs the real deskService (assignment, call boards, packing with Shipway AWB and several photos) against a tiny in-memory stand-in for the models.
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
  if (Array.isArray(v) && !isOps(c)) return v.some((x) => eq(x, c)); // a plain value matches an array field that contains it (MongoDB does the same)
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
    for (const [k, v] of Object.entries(u.$addToSet || {})) { d[k] = d[k] || []; if (!d[k].includes(v)) d[k].push(v); }
    for (const [k, v] of Object.entries(u.$pull || {})) if (v && v.$in) d[k] = (d[k] || []).filter((x) => !v.$in.includes(x));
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
  updateOne(f, u) { const d = this.docs.find((x) => match(x, f)); if (d) this._apply(d, u); return Promise.resolve({ matchedCount: d ? 1 : 0, modifiedCount: d ? 1 : 0 }); }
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
Module._load = function (req, ...rest) { if (req === 'dotenv') return { config() {} }; return origLoad.call(this, req, ...rest); };
require.cache[require.resolve('../src/models')] = { id: 'models', filename: require.resolve('../src/models'), loaded: true, exports: models };
const svc = require('../src/services/deskService');

const T0 = new Date('2026-12-10T04:00:00Z');
const reset = () => { Object.values(models).forEach((c) => { c.docs = []; }); };
const held = (orderId, extra = {}) => models.DeskOrder.docs.push({ _id: newId(), orderId, orderAt: T0, stage: 'dispatch', fuNo: 1, rev: 0, log: [], dq: { step: 'handover', hold: { at: T0, byName: 'Ravi', byId: 'r', note: 'customer asked to wait', step: 'handover', fu: 1 }, ...(extra.dq || {}) }, ...Object.fromEntries(Object.entries(extra).filter(([k]) => k !== 'dq')) });
const ship = (orderId, extra = {}) => models.ShipwayShipment.docs.push({ _id: newId(), orderId, found: true, provider: 'shipway', awb: 'AWB' + orderId, carrier: 'Delhivery', final: true, checkedAt: new Date(), ...extra });
const one = (id) => models.DeskOrder.docs.find((d) => d.orderId === id);
const run = (o = {}) => svc.reconcileHeld({ refresh: false, ...o });

test('a held order that was delivered or returned leaves Hold and shows under In-transit orders', async () => {
  reset();
  held(3708); ship(3708, { status: 'RTO delivered', statusCode: 'RTD', group: 'rto' });
  held(3068); ship(3068, { status: 'Delivered', statusCode: 'DEL', group: 'delivered' });
  const r = await run();
  assert.deepEqual(r.handedOver.map((x) => x.orderId).sort(), [3068, 3708]);
  for (const id of [3708, 3068]) {
    const d = one(id);
    assert.equal(d.stage, 'dispatched'); assert.equal(d.dq.hold, null); assert.equal(d.dq.step, 'done');
    assert.equal(d.dispatch.awb, 'AWB' + id); assert.equal(d.log.at(-1).action, 'hold_auto_released');
  }
  assert.equal((await svc.transitList({})).total, 2);
});

test('in transit, RTO in transit and NDR orders on hold also leave Hold', async () => {
  reset();
  held(3034); ship(3034, { status: 'RTO in transit', statusCode: 'RTO', group: 'rto', final: false });
  held(2941); ship(2941, { status: 'Undelivered', statusCode: 'UND', group: 'ndr', final: false });
  held(10003831, { replacementOf: 3831 }); ship(10003831, { provider: 'shiprocket', status: 'In transit', statusCode: 'INT', group: 'transit', final: false });
  const r = await run();
  assert.equal(r.handedOver.length, 3);
  assert.ok([3034, 2941, 10003831].every((id) => one(id).stage === 'dispatched'));
});

test('an order that is only booked, cancelled at the courier or unknown stays on hold', async () => {
  reset();
  held(1); ship(1, { status: 'Shipment booked', statusCode: 'SCH', group: 'other', final: false });
  held(2); ship(2, { status: 'Cancelled', statusCode: 'CAN', group: 'cancelled' });
  held(3);
  held(4); ship(4, { awb: '', status: 'In transit', statusCode: 'INT', group: 'transit', final: false });
  const r = await run();
  assert.equal(r.handedOver.length + r.replaced.length, 0);
  assert.ok([1, 2, 3, 4].every((id) => one(id).stage === 'dispatch' && one(id).dq.hold));
});

test('a status left by the other service does not release an order the team booked elsewhere', async () => {
  reset();
  held(5, { dq: { provider: { name: 'shiprocket' } } }); ship(5, { provider: 'shipway', status: 'Delivered', statusCode: 'DEL', group: 'delivered' });
  assert.equal((await run()).handedOver.length, 0);
});

test('a partial-payment original on hold is closed once its -C twin has shipped', async () => {
  reset();
  held(3826, { replacement: { orderId: 10003826, name: '#3826-C' } });
  models.DeskOrder.docs.push({ _id: newId(), orderId: 10003826, orderAt: T0, stage: 'dispatch', replacementOf: 3826, rev: 0, log: [], dq: { step: 'handover', provider: { name: 'shiprocket' } } });
  ship(10003826, { provider: 'shiprocket', status: 'Delivered', statusCode: 'DEL', group: 'delivered' });
  const r = await run();
  assert.deepEqual(r.replaced.map((x) => x.orderId), [3826]);
  const o = one(3826);
  assert.equal(o.stage, 'cancelled'); assert.equal(o.cancel.replaced, true); assert.match(o.cancel.reason, /#3826-C/); assert.equal(o.dq.hold, null);
  assert.equal(one(10003826).stage, 'dispatch'); // the twin itself is left alone
});

test('the original stays on hold while its -C twin has not shipped', async () => {
  reset();
  held(3214);
  models.DeskOrder.docs.push({ _id: newId(), orderId: 10003214, orderAt: T0, stage: 'dispatch', replacementOf: 3214, rev: 0, log: [], dq: { step: 'slip' } });
  assert.equal((await run()).replaced.length, 0);
});

test('a dry run reports but changes nothing; running again after a real run does nothing more', async () => {
  reset();
  held(3640); ship(3640, { status: 'RTO delivered', statusCode: 'RTD', group: 'rto' });
  const dry = await run({ dryRun: true });
  assert.equal(dry.handedOver.length, 1); assert.equal(one(3640).stage, 'dispatch');
  assert.equal((await run()).handedOver.length, 1);
  assert.equal((await run()).checked, 0);
});

// ---- courier lookup by the AWB the team used (the order-number lookup answers "not found" or a newer re-booked shipment)
const rocketPath = require.resolve('../src/services/shiprocketClient');
const realRocket = require(rocketPath);
const tracks = {};
const fakeRocket = { ...realRocket, isConfigured: () => true, isMock: () => false, trackByAwb: async (awb) => tracks[awb] || null, getOrderShipment: async () => ({ found: false }) };
const withRocket = async (fn) => { const keep = require.cache[rocketPath].exports; require.cache[rocketPath].exports = fakeRocket; try { await fn(); } finally { require.cache[rocketPath].exports = keep; } };
const track = (awb, text, num) => { tracks[awb] = { shipment_track: [{ current_status: text, courier_name: 'Delhivery', awb_code: awb }], shipment_status: num, shipment_track_activities: [{ date: '2026-12-18 10:00:00', 'sr-status-label': text.toUpperCase() }] }; };

test('order not found by number, or answered with a newer re-booked shipment: the AWB the team used decides', async () => {
  reset();
  await withRocket(async () => {
    held(3095, { dq: { provider: { name: 'shiprocket' }, awb: { awb: 'A3095' } } }); ship(3095, { found: false });
    held(3708, { dq: { provider: { name: 'shiprocket' }, awb: { awb: 'A3708' } } }); ship(3708, { awb: 'NEWER3708', status: 'Unknown', statusCode: '', group: 'other', final: false, provider: 'shiprocket' });
    held(2941, { dq: { awb: { awb: 'A2941' } } }); // no provider chosen
    track('A3095', 'Delivered', 7); track('A3708', 'RTO Delivered', 10); track('A2941', 'Undelivered', 21);
    const r = await svc.reconcileHeld({ dryRun: true });
    assert.equal(r.trackedByAwb, 3);
    assert.deepEqual(r.handedOver.map((x) => x.orderId).sort(), [2941, 3095, 3708]);
    assert.ok(r.handedOver.every((x) => x.awb.startsWith('A')));
  });
});

test('a Shipway order is never asked about at Shiprocket', async () => {
  reset();
  await withRocket(async () => {
    held(77, { dq: { provider: { name: 'shipway' }, awb: { awb: 'A77' } } }); track('A77', 'Delivered', 7);
    assert.equal((await svc.reconcileHeld({ dryRun: true })).handedOver.length, 0);
  });
});

test('the -C twin is found by its key when nobody linked it, and the original is closed once the twin has shipped', async () => {
  reset();
  held(3262); // no replacement link on it, no replacementOf on the twin
  models.DeskOrder.docs.push({ _id: newId(), orderId: 10003262, orderAt: T0, stage: 'dispatch', rev: 0, log: [], dq: { step: 'handover', provider: { name: 'shiprocket' } } });
  ship(10003262, { provider: 'shiprocket', status: 'Delivered', statusCode: 'DEL', group: 'delivered' });
  const r = await run();
  assert.deepEqual(r.replaced.map((x) => x.orderId), [3262]);
  assert.match(one(3262).cancel.reason, /#3262-C/);
});

test('the twin may exist only at the courier: its saved delivered status is enough', async () => {
  reset();
  held(3143); ship(10003143, { provider: 'shiprocket', status: 'Delivered', statusCode: 'DEL', group: 'delivered' });
  assert.deepEqual((await run()).replaced.map((x) => x.orderId), [3143]);
});

test('an original whose own AWB shows delivered is still closed as replaced when its -C twin has shipped (never counted as a second dispatched order)', async () => {
  reset();
  held(3826, { dq: { provider: { name: 'shiprocket' }, awb: { awb: 'A3826' } } }); ship(3826, { provider: 'shiprocket', status: 'Delivered', statusCode: 'DEL', group: 'delivered' });
  ship(10003826, { provider: 'shiprocket', status: 'Delivered', statusCode: 'DEL', group: 'delivered' });
  const r = await run();
  assert.deepEqual(r.replaced.map((x) => x.orderId), [3826]); assert.equal(r.handedOver.length, 0);
});

test('booked at one service, shipped from the other: the other service counts, whatever AWB it carries, once its parcel has moved', async () => {
  reset();
  const shipwayPath = require.resolve('../src/services/shipwayClient');
  const real = require(shipwayPath);
  const fake = { ...real, isConfigured: () => true, getOrderShipmentDetails: async (id) => (id === 3708 ? { found: true, id: '3708', response: { current_status_code: 'RTD', current_status: 'RTO delivered', awbno: 'A3708', carrier: 'Xpressbees', time: '2026-12-17 10:00:00' } } : id === 3709 ? { found: true, id: '3709', response: { current_status_code: 'DEL', current_status: 'Delivered', awbno: 'SOMEONE-ELSES', carrier: 'X' } } : id === 3710 ? { found: true, id: '3710', response: { current_status_code: 'SCH', current_status: 'Shipment booked', awbno: 'B3710', carrier: 'X' } } : { found: false }) };
  require.cache[shipwayPath].exports = fake;
  try {
    await withRocket(async () => {
      held(3708, { dq: { provider: { name: 'shiprocket' }, awb: { awb: 'A3708' } } }); ship(3708, { provider: 'shiprocket', awb: 'NEWER', status: 'Unknown', statusCode: '', group: 'other', final: false });
      held(3709, { dq: { provider: { name: 'shiprocket' }, awb: { awb: 'A3709' } } }); // Shipway answers with a DIFFERENT AWB, but it is delivered: the parcel moved
      held(3710, { dq: { provider: { name: 'shiprocket' }, awb: { awb: 'A3710' } } }); // Shipway only has it booked: stays on hold
      const r = await svc.reconcileHeld({ dryRun: true });
      assert.deepEqual(r.handedOver.map((x) => x.orderId).sort(), [3708, 3709]);
      assert.equal(r.handedOver.find((x) => x.orderId === 3708).group, 'rto');
      assert.equal(r.left.length, 1); assert.equal(r.left[0].orderId, 3710); assert.match(r.left[0].other, /Shipway: Shipment booked/);
    });
  } finally { require.cache[shipwayPath].exports = real; }
});

test('a -C twin that exists only inside Shiprocket (no desk order, nothing saved) closes its held original once it is delivered', async () => {
  reset();
  const fake2 = { ...fakeRocket, getOrderShipment: async (id) => (id === 10002973 ? { found: true, id: '2973-C', response: { order: { channel_order_id: '2973-C', shipments: [{ awb: 'AC1', courier: 'Delhivery' }] }, track: { shipment_track: [{ current_status: 'Delivered', awb_code: 'AC1' }], shipment_status: 7, shipment_track_activities: [] } } } : { found: false }) };
  const keep = require.cache[rocketPath].exports; require.cache[rocketPath].exports = fake2;
  try {
    held(2973, { dq: { provider: { name: 'shiprocket' }, awb: { awb: 'A2973' } } });
    held(2974, { dq: { provider: { name: 'shiprocket' }, awb: { awb: 'A2974' } } });
    const r = await svc.reconcileHeld({ dryRun: true });
    assert.deepEqual(r.replaced.map((x) => x.orderId), [2973]);
    assert.equal(r.replaced[0].twin, '#2973-C');
    assert.match(r.left.find((x) => x.orderId === 2974).other, /#2974-C at Shiprocket: not found/);
  } finally { require.cache[rocketPath].exports = keep; }
});

test('track-debug returns only status fields', async () => {
  await withRocket(async () => {
    track('ZZ1', 'Delivered', 7);
    const r = await svc.trackDebug(['ZZ1', 'NONE']);
    assert.equal(r[0].current_status, 'Delivered'); assert.equal(r[1].tracking, 'none');
  });
});

test('a cancelled -C desk order does not hide the live -C2 twin, and -C2 is also asked at Shiprocket', async () => {
  reset();
  const delivered = (name) => ({ found: true, id: name, response: { order: { channel_order_id: name, shipments: [{ awb: 'AC2', courier: 'Delhivery' }] }, track: { shipment_track: [{ current_status: 'Delivered', awb_code: 'AC2' }], shipment_status: 7, shipment_track_activities: [] } } });
  const fake3 = { ...fakeRocket, getOrderShipment: async (id) => (id === 20003214 ? delivered('3214-C2') : { found: false }) };
  const keep = require.cache[rocketPath].exports; require.cache[rocketPath].exports = fake3;
  try {
    held(3214, { replacement: { orderId: 10003214, name: '#3214-C' } });
    models.DeskOrder.docs.push({ _id: newId(), orderId: 10003214, orderAt: T0, stage: 'cancelled', replacementOf: 3214, rev: 0, log: [], dq: { step: 'slip' } });
    const r = await svc.reconcileHeld({ dryRun: true });
    assert.deepEqual(r.replaced.map((x) => x.orderId), [3214]);
    assert.equal(r.replaced[0].twin, '#3214-C2');
  } finally { require.cache[rocketPath].exports = keep; }
});
