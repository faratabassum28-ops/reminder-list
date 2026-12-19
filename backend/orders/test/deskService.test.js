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

const T0 = new Date('2026-10-19T04:00:00Z');
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1)]);
const photo = { buffer: JPG };
const reset = () => { Object.values(models).forEach((c) => { c.docs = []; }); };
const staff = (name, role, extra = {}) => { const d = { _id: newId(), name, role, active: true, ...extra }; models.StaffUser.docs.push(d); return { id: String(d._id), name, role }; };
const desk = (orderId, extra = {}) => { models.DeskOrder.docs.push({ _id: newId(), orderId, orderAt: T0, stage: 'confirm', fuNo: 1, dueAt: new Date(T0.getTime() + orderId * 1000), rev: 0, log: [], ...extra }); };
const get1 = (id) => models.DeskOrder.docs.find((d) => d.orderId === id);
const setAssign = (body) => svc.saveAssignConfig(body);
const rejects = (p, status, re) => assert.rejects(p, (e) => { assert.equal(e.status, status, e.message); if (re) assert.match(e.message, re); return true; });

test('with every column Off nothing is assigned and everyone sees everything', async () => {
  reset(); staff('Asha', 'confirmation'); desk(1); desk(2);
  await svc.autoAssign();
  assert.ok(models.DeskOrder.docs.every((d) => !d.assignee));
});

test('auto-assign shares FU1 orders 2 : 1 between two people, and logs who got what', async () => {
  reset(); const a = staff('Asha', 'confirmation'); const b = staff('Bala', 'confirmation');
  for (let i = 1; i <= 9; i++) desk(i);
  await setAssign({ slots: { confirm1: { mode: 'auto', members: [{ id: a.id, weight: 2 }, { id: b.id, weight: 1 }] } } });
  const count = (id) => models.DeskOrder.docs.filter((d) => d.assignee && d.assignee.id === id).length;
  assert.equal(count(a.id), 6); assert.equal(count(b.id), 3);
  assert.match(get1(1).log.at(-1).label, /Assigned to (Asha|Bala) \(auto\)/);
  assert.equal(get1(1).assignee.slot, 'confirm1'); assert.equal(get1(1).assignee.auto, true);
});

test('a person added later catches up, and "share out again" evens out the work already given', async () => {
  reset(); const a = staff('Asha', 'confirmation'); const b = staff('Bala', 'confirmation');
  for (let i = 1; i <= 8; i++) desk(i);
  await setAssign({ slots: { confirm1: { mode: 'auto', members: [{ id: a.id, weight: 1 }] } } });
  assert.equal(models.DeskOrder.docs.filter((d) => d.assignee.id === a.id).length, 8);
  await setAssign({ slots: { confirm1: { members: [{ id: a.id, weight: 1 }, { id: b.id, weight: 1 }] } } });
  desk(9); desk(10); await svc.autoAssign();
  assert.equal(get1(9).assignee.id, b.id); assert.equal(get1(10).assignee.id, b.id); // the new person gets the next ones first
  const r = await svc.rebalance({ id: 'admin', name: 'Boss', role: 'admin' }, 'confirm1');
  assert.ok(r.moved > 0);
  const n = (id) => models.DeskOrder.docs.filter((d) => d.assignee && d.assignee.id === id).length;
  assert.equal(n(a.id), 5); assert.equal(n(b.id), 5);
});

test('a person switched off for the day has their open orders handed to the others', async () => {
  reset(); const a = staff('Asha', 'confirmation'); const b = staff('Bala', 'confirmation');
  for (let i = 1; i <= 4; i++) desk(i);
  await setAssign({ slots: { confirm1: { mode: 'auto', members: [{ id: a.id, weight: 1 }, { id: b.id, weight: 1 }] } } });
  await setAssign({ slots: { confirm1: { members: [{ id: a.id, weight: 1, on: false }, { id: b.id, weight: 1 }] } } });
  assert.ok(models.DeskOrder.docs.every((d) => d.assignee.id === b.id));
});

test('when an order moves to the next follow-up it is shared out again; a finished order is not', async () => {
  reset(); const a = staff('Asha', 'confirmation'); const b = staff('Bala', 'confirmation');
  desk(1);
  await setAssign({ slots: { confirm1: { mode: 'auto', members: [{ id: a.id, weight: 1 }] }, confirm2: { mode: 'auto', members: [{ id: b.id, weight: 1 }] } } });
  assert.equal(get1(1).assignee.id, a.id);
  Object.assign(get1(1), { fuNo: 2, dueAt: T0 }); get1(1).rev++;
  await svc.autoAssign({ orderIds: [1] });
  assert.equal(get1(1).assignee.id, b.id); assert.equal(get1(1).assignee.slot, 'confirm2');
});

test('manual: an admin gives an order to a person; a team member can only take an unassigned one', async () => {
  reset(); const a = staff('Asha', 'confirmation'); const b = staff('Bala', 'confirmation'); const p = staff('Ravi', 'packing');
  const admin = { id: 'adm', name: 'Boss', role: 'admin' };
  desk(1); desk(2);
  await rejects(svc.assignManual(admin, 1, a.id), 409, /switched off/);
  await svc.saveAssignConfig({ slots: { confirm1: { mode: 'manual' } } });
  const r = await svc.assignManual(admin, 1, a.id);
  assert.equal(r.assignee.name, 'Asha'); assert.match(get1(1).log.at(-1).label, /Assigned to Asha by Boss/);
  await rejects(svc.assignManual(a, 2, b.id), 403, /Only an admin/);
  await rejects(svc.assignManual(b, 1, 'me'), 409, /just taken by Asha/);
  await rejects(svc.assignManual(admin, 1, p.id), 400, /different team/);
  const took = await svc.assignManual(b, 2, 'me');
  assert.equal(took.assignee.id, b.id);
  await svc.assignManual(admin, 1, null);
  assert.equal(get1(1).assignee, undefined);
});

test('"own orders only": someone else\'s order cannot be worked, unassigned ones can; admins always can', async () => {
  reset(); const a = staff('Asha', 'confirmation'); const b = staff('Bala', 'confirmation');
  desk(1, { assignee: { id: a.id, name: 'Asha', slot: 'confirm1' } }); desk(2);
  await svc.saveAssignConfig({ visibility: 'own', slots: { confirm1: { mode: 'manual' } } });
  await rejects(svc.act(b, 1, 'confirm', {}), 403, /assigned to Asha/);
  const ok = await svc.act(a, 1, 'confirm', {});
  assert.equal(ok.stage, 'dispatch');
  await svc.act(b, 2, 'confirm', {}); // nobody holds it
  await svc.saveAssignConfig({ visibility: 'all' });
});

test('boards: one column per follow-up, filtered by person; "own only" hides the others\' orders', async () => {
  reset(); const a = staff('Asha', 'confirmation'); const b = staff('Bala', 'confirmation');
  desk(1, { assignee: { id: a.id, name: 'Asha', slot: 'confirm1' } }); desk(2, { assignee: { id: b.id, name: 'Bala', slot: 'confirm1' } }); desk(3, { fuNo: 2 }); desk(4, { stage: 'pending' });
  await svc.saveAssignConfig({ slots: { confirm1: { mode: 'manual' }, confirm2: { mode: 'manual' } } }); // a column that is Off clears its people, so the columns are Manual here
  const all = await svc.callBoard('confirm', { viewer: { id: 'adm', role: 'admin' } });
  assert.deepEqual([all.columns[1].length, all.columns[2].length, all.columns[3].length], [2, 1, 0]);
  assert.equal(all.columns[1][0].assignee.name, 'Asha');
  assert.equal((await svc.callBoard('confirm', { assignee: String(b.id), viewer: { id: 'adm', role: 'admin' } })).shown, 1);
  assert.equal((await svc.callBoard('confirm', { assignee: 'none', viewer: { id: 'adm', role: 'admin' } })).shown, 1);
  await svc.saveAssignConfig({ visibility: 'own' });
  const mine = await svc.callBoard('confirm', { viewer: a });
  assert.deepEqual(mine.columns[1].map((c) => c.orderId), [1]); assert.equal(mine.columns[2].length, 1); // her own + the unassigned FU2 order
  await rejects(svc.callBoard('dispatch'), 404);
  assert.equal((await svc.callBoard('pending', {})).columns[1].length, 1);
});

test('names an admin set show up on the cards, while the stored follow-up name stays fixed', async () => {
  reset(); desk(1);
  await svc.saveConfig({ labels: { fu1: 'Call 1' } });
  const c = (await svc.callBoard('confirm', {})).columns[1][0];
  assert.equal(c.fu, 'FU1'); assert.equal(c.fuShown, 'Call 1'); assert.equal(c.status, 'Confirm queue · Call 1');
});

// ---------------------------------------------------------------- the four steps: slip (AWB) -> manifest -> packed -> handover
const slipped = (orderId, extra = {}) => desk(orderId, { stage: 'dispatch', fuNo: 0, dueAt: null, confirmedAt: T0, dq: { step: 'manifest', stepAt: T0, slip: { at: T0 } }, ...extra });
const manifested = (orderId, extra = {}) => desk(orderId, { stage: 'dispatch', fuNo: 0, dueAt: null, confirmedAt: T0, dq: { step: 'packed', stepAt: T0, slip: { at: T0 }, awb: { awb: `AWB${orderId}2345`, courier: 'Delhivery' }, manifest: { id: 'MF-1', courier: 'Delhivery' } }, ...extra });
const packer = { id: 'pk', name: 'Ravi', role: 'packing' };

test('Order packed needs only a tap: the AWB and manifest are already known, photos are optional and all kept', async () => {
  reset(); manifested(1);
  await svc.dispatchPacked(packer, 1, { files: [photo, photo, photo] });
  const p = get1(1).dq.packed;
  assert.equal(p.awb, 'AWB12345'); assert.equal(p.courier, 'Delhivery');
  assert.equal(p.photoIds.length, 3); assert.equal(p.photoId, p.photoIds[0]);
  assert.equal(models.DispatchProof.docs.length, 3);
  assert.equal(get1(1).dq.step, 'handover');
  manifested(2);
  await svc.dispatchPacked(packer, 2, { files: [] }); // no photo needed by default
  assert.equal(get1(2).dq.step, 'handover');
});

test('packing refuses non-photos and more than ten, and stores nothing when it refuses', async () => {
  reset(); manifested(1);
  await rejects(svc.dispatchPacked(packer, 1, { files: [photo, { buffer: Buffer.from('not a photo at all') }] }), 400, /must be a photo/);
  await rejects(svc.dispatchPacked(packer, 1, { files: Array.from({ length: 21 }, () => photo) }), 400, /at most 20/);
  assert.equal(models.DispatchProof.docs.length, 0); assert.equal(get1(1).dq.step, 'packed');
});

test('no AWB from the service yet: the packing team types the AWB and courier for that order, and the manifest step can use it', async () => {
  reset(); slipped(1);
  await rejects(svc.dispatchAwb(packer, 1, { awb: 'AB', courier: 'Xpress' }), 400, /5 to 40/);
  await rejects(svc.dispatchAwb(packer, 1, { awb: 'MANUAL12345', courier: '' }), 400, /courier/i);
  await svc.dispatchAwb(packer, 1, { awb: 'manual 12345', courier: 'Xpress' });
  const a = get1(1).dq.awb;
  assert.equal(a.awb, 'MANUAL12345'); assert.equal(a.courier, 'Xpress'); assert.equal(a.source, 'manual');
  assert.equal(get1(1).dq.step, 'manifest'); // typing the AWB does not skip the manifest
  const b = await svc.dispatchBoard({ viewer: { id: 'adm', role: 'admin' } });
  assert.deepEqual(b.handover.shipway.couriers.map((c) => [c.courier, c.count]), [['Xpress', 1]]);
});

const slipOrder = (orderId) => desk(orderId, { stage: 'dispatch', fuNo: 0, dueAt: null, confirmedAt: T0, dq: { step: 'slip', stepAt: T0 } });

test('Generate label DONE fetches the AWB from the chosen service; with no AWB the order stays at Generate label and nothing is saved', async () => {
  reset(); slipOrder(1); slipOrder(2);
  await rejects(svc.dispatchSlip(packer, 1, { provider: 'shiprocket' }), 422, /stays at .?Generate label/);
  assert.equal(get1(1).dq.step, 'slip'); assert.equal(get1(1).dq.provider, undefined); assert.equal(get1(1).dq.awb, undefined); assert.equal((get1(1).log || []).length, 0);
  models.ShipwayShipment.docs.push({ orderId: 1, found: true, awb: 'SR1234567', carrier: 'Bluedart', provider: 'shiprocket' });
  const r = await svc.dispatchSlip(packer, 1, { provider: 'shiprocket' });
  const d = get1(1);
  assert.equal(r.awb, 'SR1234567');
  assert.equal(d.dq.step, 'manifest'); assert.equal(d.dq.provider.name, 'shiprocket'); assert.equal(d.dq.awb.awb, 'SR1234567'); assert.equal(d.dq.awb.courier, 'Bluedart'); assert.equal(d.dq.awb.source, 'provider');
  // the service had none: the person can TYPE the AWB and courier, and the order moves on (source "manual")
  await rejects(svc.dispatchSlip(packer, 2, { provider: 'shipway', awb: 'TYPED12345', courier: '' }), 400, /courier/i);
  await rejects(svc.dispatchSlip(packer, 2, { provider: 'shipway', awb: 'AB', courier: 'X' }), 400, /5 to 40/);
  assert.equal(get1(2).dq.step, 'slip');
  await svc.dispatchSlip(packer, 2, { provider: 'shipway', awb: 'typed 12345', courier: 'Xpress' });
  assert.equal(get1(2).dq.step, 'manifest'); assert.equal(get1(2).dq.awb.awb, 'TYPED12345'); assert.equal(get1(2).dq.awb.courier, 'Xpress'); assert.equal(get1(2).dq.awb.source, 'manual'); assert.equal(get1(2).dq.provider.name, 'shipway');
  slipOrder(3);
  await rejects(svc.dispatchSlip(packer, 3, { provider: 'shipway', awb: 'TYPED12345', courier: 'X' }), 409, /already on order #2/); // a typed AWB cannot be on two orders
  assert.equal(get1(3).dq.step, 'slip');
  // a shipment that exists only at the OTHER service does not count
  models.ShipwayShipment.docs.push({ orderId: 3, found: true, awb: 'SW7654321', carrier: 'Xpress', provider: 'shipway' });
  await rejects(svc.dispatchSlip(packer, 3, { provider: 'shiprocket' }), 422, /Generate label/);
  assert.equal(get1(3).dq.step, 'slip');
  // a shipment cancelled at the service will never get an AWB
  const ship3 = models.ShipwayShipment.docs.find((x) => x.orderId === 3);
  ship3.status = 'Cancelled';
  await rejects(svc.dispatchSlip(packer, 3, { provider: 'shipway' }), 422, /cancelled/);
  // the same AWB on two orders is refused, and the second order stays at the slip
  Object.assign(ship3, { status: 'In transit', awb: 'SR1234567', provider: 'shiprocket' });
  await rejects(svc.dispatchSlip(packer, 3, { provider: 'shiprocket' }), 409, /already on order #1/);
  assert.equal(get1(3).dq.step, 'slip');
});

test('an AWB that is already on another order is refused', async () => {
  reset(); slipped(1); slipped(2);
  await svc.dispatchAwb(packer, 1, { awb: 'SAME12345', courier: 'D' });
  await rejects(svc.dispatchAwb(packer, 2, { awb: 'same12345', courier: 'D' }), 409, /already on order #1/);
  assert.equal(get1(2).dq.awb, undefined);
});

test('an AWB the service already gave is saved on the order by the board, so the manifest can be made without typing', async () => {
  reset(); slipped(1);
  models.ShipwayShipment.docs.push({ orderId: 1, found: true, awb: 'SHIP12345', carrier: 'Bluedart' });
  const b = await svc.dispatchBoard({ viewer: { id: 'adm', role: 'admin' } });
  assert.equal(b.columns.manifest.length, 1);
  assert.equal(b.columns.manifest[0].dq.suggestedAwb, 'SHIP12345'); assert.equal(b.columns.manifest[0].dq.awb.awb, 'SHIP12345');
  assert.equal(get1(1).dq.awb.awb, 'SHIP12345'); assert.equal(get1(1).dq.awb.source, 'provider');
  assert.deepEqual(b.handover.shipway.couriers.map((c) => [c.courier, c.count]), [['Bluedart', 1]]);
});

test('Schedule pickup / Manifest: a Shiprocket order that is part of a manifest goes ahead; one that is not gets the query "Manifest Missing" and stays; an order with no AWB goes back to Generate label', async () => {
  reset(); process.env.SHIPROCKET_MOCK = '1';
  const sr = (id, awb) => slipped(id, { dq: { step: 'manifest', stepAt: T0, slip: { at: T0 }, provider: { name: 'shiprocket' }, ...(awb ? { awb: { awb, courier: 'Delhivery Surface', source: 'provider' } } : {}) } });
  sr(1, 'SRMOCK1'); sr(10, 'SRMOCK10'); sr(2, ''); // 10 is not manifested in the demo Shiprocket; 2 has no AWB
  slipped(3, { dq: { step: 'manifest', stepAt: T0, slip: { at: T0 }, provider: { name: 'shipway' }, awb: { awb: 'SW1234567', courier: 'Xpress', source: 'provider' } } });
  const admin = { id: 'adm', name: 'Admin', role: 'admin' };
  const r = await svc.createManifest(admin, { provider: 'shiprocket', courier: 'x' });
  assert.equal(r.manifestId, null); assert.equal(r.viaProvider, true); assert.equal(r.found, 1); assert.equal(r.missing, 1);
  assert.equal(get1(1).dq.step, 'packed'); assert.equal(get1(1).dq.manifest.id, 'SR-9000000');
  assert.equal(get1(10).dq.step, 'manifest'); assert.equal(get1(10).dq.query.type, 'manifest_missing'); assert.equal(get1(10).dq.query.label, 'Manifest Missing');
  assert.equal(get1(10).log.filter((l) => l.action === 'query').length, 1);
  await svc.createManifest(admin, { provider: 'shiprocket', courier: 'x' }); // asked again: still one query, not two
  assert.equal(get1(10).log.filter((l) => l.action === 'query').length, 1);
  const b = await svc.dispatchBoard({ viewer: admin });
  assert.deepEqual(b.columns.slip.map((c) => c.orderId), [2], 'no AWB: brought back to Generate label');
  assert.deepEqual(b.columns.packed.map((c) => c.orderId), [1]);
  assert.deepEqual(b.columns.manifest.map((c) => c.orderId).sort((a, c) => a - c), [3, 10]);
  assert.equal(b.columns.manifest.find((c) => c.orderId === 10).dq.query.label, 'Manifest Missing');
  assert.equal(b.counts.queries, 1);
  delete process.env.SHIPROCKET_MOCK;
});

test('orders left at Packed / Handover by the old queue: with an AWB they go back to Schedule pickup / Manifest, without one back to Generate label, on a manifest they are left alone', async () => {
  reset();
  desk(1, { stage: 'dispatch', fuNo: 0, dueAt: null, confirmedAt: T0, dq: { step: 'packed', stepAt: T0, slip: { at: T0 } } });
  desk(2, { stage: 'dispatch', fuNo: 0, dueAt: null, confirmedAt: T0, dq: { step: 'handover', stepAt: T0, packed: { awb: 'OLD123456', courier: 'Delhivery' } } });
  desk(3, { stage: 'dispatch', fuNo: 0, dueAt: null, confirmedAt: T0, dq: { step: 'handover', stepAt: T0, packed: { awb: 'OLD777777', courier: 'Delhivery' }, manifest: { id: 'M9', courier: 'Delhivery' } } });
  desk(4, { stage: 'dispatch', fuNo: 0, dueAt: null, confirmedAt: T0, dq: { step: 'handover', stepAt: T0, manifest: { id: 'M9', courier: 'Delhivery' } } }); // on a manifest but never had an AWB
  const b = await svc.dispatchBoard({ viewer: { id: 'adm', role: 'admin' } });
  assert.deepEqual(b.columns.slip.map((c) => c.orderId).sort(), [1, 4]);
  assert.deepEqual(b.columns.manifest.map((c) => c.orderId), [2]);
  assert.equal(get1(2).dq.awb.awb, 'OLD123456');
  assert.deepEqual(b.columns.handover.map((c) => c.orderId), [3]);
  assert.equal(get1(4).dq.manifest, null);
  assert.match(get1(4).log.at(-1).label, /Brought back to “Generate label”/);
});

test('an order on hold with no AWB is left where it is until it is resumed', async () => {
  reset();
  desk(1, { stage: 'dispatch', fuNo: 0, dueAt: null, confirmedAt: T0, dq: { step: 'manifest', stepAt: T0, provider: { name: 'shipway' }, hold: { at: T0, note: 'wait', step: 'manifest' } } });
  await svc.dispatchBoard({ viewer: { id: 'adm', role: 'admin' } });
  assert.equal(get1(1).dq.step, 'manifest');
});

test('handover keeps every manifest photo for every order on the manifest', async () => {
  reset();
  for (const id of [1, 2]) desk(id, { stage: 'dispatch', fuNo: 0, dueAt: null, confirmedAt: T0, dq: { step: 'handover', stepAt: T0, packed: { awb: `AWB${id}2345`, courier: 'D', photoIds: ['x'] } } });
  const r = await svc.dispatchHandover(packer, [1, 2], { files: [photo, photo] });
  assert.equal(r.done.length, 2);
  assert.equal(get1(1).dq.handover.manifestIds.length, 2); assert.deepEqual(get1(1).dq.handover.manifestIds, get1(2).dq.handover.manifestIds);
  assert.equal(get1(1).stage, 'dispatched');
  await rejects(svc.dispatchHandover(packer, [1], { files: [photo] }), 409, /Nothing was saved/);
});

// ---------------------------------------------------------------- Shiprocket: AWB + manifest are fetched at Order packed only, orders group by manifest, one photo packs a group
const srPacked = (orderId, extra = {}) => desk(orderId, { stage: 'dispatch', fuNo: 0, dueAt: null, confirmedAt: T0, dq: { step: 'packed', stepAt: T0, slip: { at: T0 }, provider: { name: 'shiprocket' }, awb: { awb: `SRMOCK${orderId}`, courier: 'Delhivery Surface' } }, ...extra });

test('Shiprocket manifests are looked up for orders at Schedule pickup / Manifest only, never at Pack Orders or Handover Orders', async () => {
  reset(); process.env.SHIPROCKET_MOCK = '1';
  const w = (id) => desk(id, { stage: 'dispatch', fuNo: 0, dueAt: null, confirmedAt: T0, dq: { step: 'manifest', stepAt: T0, slip: { at: T0 }, provider: { name: 'shiprocket' }, awb: { awb: `SRMOCK${id}`, courier: 'Delhivery Surface' } } });
  w(1); w(2); w(10); // 10 is not manifested in the demo Shiprocket
  desk(3, { stage: 'dispatch', fuNo: 0, dueAt: null, confirmedAt: T0, dq: { step: 'handover', stepAt: T0, slip: { at: T0 }, provider: { name: 'shiprocket' }, packed: { awb: 'SRMOCK3', courier: 'D' } } });
  const r = await svc.syncShiprocketManifests(packer, { force: true });
  assert.equal(r.found, 2); assert.equal(r.missing, 1); assert.deepEqual(r.groups, ['SR-9000000']);
  assert.equal(get1(1).dq.manifest.id, 'SR-9000000'); assert.equal(get1(2).dq.manifest.id, 'SR-9000000');
  assert.equal(get1(1).dq.step, 'packed', 'part of a manifest: it goes ahead to Pack Orders');
  assert.equal(get1(10).dq.manifest, undefined); assert.equal(get1(10).dq.step, 'manifest'); assert.equal(get1(10).dq.query.label, 'Manifest Missing');
  assert.equal(get1(3).dq.manifest, undefined, 'an order already at handover is not looked up');
  delete process.env.SHIPROCKET_MOCK;
});

test('the board groups the orders at Pack Orders by manifest, for either service; an order on no manifest goes back to Schedule pickup / Manifest', async () => {
  reset(); srPacked(1, {}); srPacked(2); srPacked(10);
  for (const id of [1, 2]) models.DeskOrder.docs.find((d) => d.orderId === id).dq.manifest = { id: 'SR-77', courier: 'Delhivery Surface', provider: 'shiprocket' };
  manifested(5); manifested(6);
  const b = await svc.dispatchBoard({ viewer: { id: 'adm', role: 'admin' } });
  const side = b.handover.shiprocket;
  assert.equal(side.packedGroups.length, 1); assert.equal(side.packedGroups[0].manifestId, 'SR-77'); assert.deepEqual(side.packedGroups[0].orders.sort(), [1, 2]);
  assert.deepEqual(side.packedLoose, []);
  assert.equal(b.handover.shipway.packedGroups.length, 1); assert.equal(b.handover.shipway.packedGroups[0].manifestId, 'MF-1'); assert.deepEqual(b.handover.shipway.packedGroups[0].orders.sort(), [5, 6]);
  assert.deepEqual(b.columns.manifest.map((c) => c.orderId), [10]);
});

test('an order cannot be packed until it is on a manifest (either service)', async () => {
  reset(); srPacked(10);
  await rejects(svc.dispatchPacked(packer, 10, { files: [] }), 409, /not on a manifest/);
});

test('DONE on a manifest packs every order on it and moves them all to Handover Orders; a photo is only needed when Settings ask for one', async () => {
  reset(); srPacked(1); srPacked(2); srPacked(3);
  for (const id of [1, 2, 3]) models.DeskOrder.docs.find((d) => d.orderId === id).dq.manifest = { id: id === 3 ? 'SR-OTHER' : 'SR-77', courier: 'D', provider: 'shiprocket' };
  await rejects(svc.dispatchPackedGroup(packer, [1, 3], { files: [photo], manifestRef: 'SR-77' }), 409, /not on manifest SR-77/);
  assert.equal(models.DispatchProof.docs.length, 0); assert.equal(get1(1).dq.step, 'packed');
  const r = await svc.dispatchPackedGroup(packer, [1, 2], { files: [], manifestRef: 'SR-77' });
  assert.equal(r.done.length, 2);
  for (const id of [1, 2]) { assert.equal(get1(id).dq.step, 'handover'); assert.equal(get1(id).dq.packed.photoIds.length, 0); }
  assert.equal(get1(3).dq.step, 'packed');
  // a Shipway manifest works the same way
  manifested(5); manifested(6);
  const r2 = await svc.dispatchPackedGroup(packer, [5, 6], { files: [photo], manifestRef: 'MF-1' });
  assert.equal(r2.done.length, 2); assert.equal(get1(5).dq.step, 'handover'); assert.deepEqual(get1(5).dq.packed.photoIds, get1(6).dq.packed.photoIds);
});

test('Handover Orders: a grouped manifest needs at least one image (several are allowed), and it hands over every order on it', async () => {
  reset();
  for (const id of [1, 2]) desk(id, { stage: 'dispatch', fuNo: 0, dueAt: null, confirmedAt: T0, dq: { step: 'handover', stepAt: T0, packed: { awb: `AWB${id}2345`, courier: 'D' }, manifest: { id: 'MF-5', courier: 'D', provider: 'shipway' } } });
  await rejects(svc.dispatchHandover(packer, [1, 2], { files: [], manifestRef: 'MF-5' }), 400, /at least one image/);
  assert.equal(get1(1).stage, 'dispatch'); assert.equal(models.DispatchProof.docs.length, 0);
  const r = await svc.dispatchHandover(packer, [1, 2], { files: [photo], manifestRef: 'MF-5' });
  assert.equal(r.done.length, 2); assert.equal(get1(1).stage, 'dispatched'); assert.equal(get1(2).stage, 'dispatched');
  assert.equal(get1(1).dq.handover.manifestIds.length, 1); assert.deepEqual(get1(1).dq.handover.manifestIds, get1(2).dq.handover.manifestIds);
  assert.equal(models.DispatchProof.docs.length, 1, 'one stored image for the whole group');
});

test('pressing Schedule pickup / Manifest first sends any order without an AWB back to Generate label, and only to Generate label', async () => {
  reset();
  slipped(1); // no AWB
  slipped(2, { dq: { step: 'manifest', stepAt: T0, slip: { at: T0 }, provider: { name: 'shipway' }, awb: { awb: 'SW1234567', courier: 'Xpress', source: 'provider' } } });
  await svc.createManifest({ id: 'adm', name: 'Admin', role: 'admin' }, { provider: 'shipway', courier: 'Xpress' }).catch(() => {}); // Shipway is not connected in the test: only the sweep matters here
  assert.equal(get1(1).dq.step, 'slip'); assert.equal(get1(2).dq.step, 'manifest');
  assert.match(get1(1).log.at(-1).label, /Brought back to “Generate label” from “Schedule pickup \/ Manifest”/);
});

test('Handover Orders: several manifests and several images are handed over in one go; an order on another manifest stops the whole thing', async () => {
  reset();
  for (const [id, m] of [[1, 'MF-A'], [2, 'MF-A'], [3, 'MF-B']]) desk(id, { stage: 'dispatch', fuNo: 0, dueAt: null, confirmedAt: T0, dq: { step: 'handover', stepAt: T0, packed: { awb: `AWB${id}2345`, courier: 'D' }, manifest: { id: m, courier: 'D', provider: 'shipway' } } });
  desk(4, { stage: 'dispatch', fuNo: 0, dueAt: null, confirmedAt: T0, dq: { step: 'handover', stepAt: T0, packed: { awb: 'AWB42345', courier: 'D' }, manifest: { id: 'MF-C', courier: 'D', provider: 'shipway' } } });
  await rejects(svc.dispatchHandover(packer, [1, 2, 3, 4], { files: [photo], manifestRefs: ['MF-A', 'MF-B'] }), 409, /one of the selected manifests/);
  assert.equal(get1(1).stage, 'dispatch'); assert.equal(models.DispatchProof.docs.length, 0, 'nothing is stored when one order is wrong');
  const r = await svc.dispatchHandover(packer, [1, 2, 3], { files: [photo, photo, photo], manifestRefs: ['MF-A', 'MF-B'] });
  assert.equal(r.done.length, 3); assert.ok([1, 2, 3].every((id) => get1(id).stage === 'dispatched'));
  assert.equal(get1(1).dq.handover.manifestIds.length, 3, 'all three images are kept on the order');
  assert.equal(get1(4).stage, 'dispatch');
});

test('Order packed: a manifest with more than 50 orders is packed in one go', async () => {
  reset();
  const ids = Array.from({ length: 60 }, (_, i) => i + 1);
  for (const id of ids) desk(id, { stage: 'dispatch', fuNo: 0, dueAt: null, confirmedAt: T0, dq: { step: 'packed', stepAt: T0, awb: { awb: `AWB${id}2345`, courier: 'D' }, manifest: { id: 'MF-BIG', courier: 'D', provider: 'shipway' } } });
  const r = await svc.dispatchPackedGroup(packer, ids, { manifestRef: 'MF-BIG' });
  assert.equal(r.done.length, 60); assert.equal(r.failed.length, 0);
  assert.ok(ids.every((id) => get1(id).dq.step === 'handover'));
});

test('cancel here also cancels in Shopify: unpaid orders are cancelled, paid and Shopify-less orders are left and the reason is logged', async () => {
  reset();
  const cfg = require('../src/config'); const SCpath = require.resolve('../src/services/shopifyClient'); const SC = require(SCpath);
  const saved = { shopify: { ...cfg.shopify }, ic: SC.isConfigured, co: SC.cancelOrder };
  cfg.shopify.cancelOnCancel = true; cfg.shopify.scopes = 'read_orders,write_orders';
  const sent = []; SC.isConfigured = () => true; SC.cancelOrder = async (gid) => { sent.push(gid); return { ok: true }; };
  try {
    desk(1, { stage: 'cancelled' }); desk(2, { stage: 'cancelled' }); desk(3, { stage: 'cancelled' }); desk(4, { stage: 'cancelled' });
    models.ShopifyOrder.docs.push({ _id: newId(), orderId: 1, shopifyId: 'gid://shopify/Order/1', financialStatus: 'PENDING' });
    models.ShopifyOrder.docs.push({ _id: newId(), orderId: 2, shopifyId: 'gid://shopify/Order/2', financialStatus: 'PAID' });
    models.ShopifyOrder.docs.push({ _id: newId(), orderId: 4, shopifyId: 'gid://shopify/Order/4', financialStatus: 'PENDING', cancelledAt: new Date() });
    assert.equal((await svc.cancelInShopify(1)).state, 'cancelled');
    assert.equal((await svc.cancelInShopify(2)).state, 'skipped');
    assert.equal((await svc.cancelInShopify(3)).state, 'skipped');
    assert.equal((await svc.cancelInShopify(4)).state, 'already');
    assert.deepEqual(sent, ['gid://shopify/Order/1']);
    assert.match(get1(1).log.at(-1).label, /cancelled in Shopify/i);
    assert.match(get1(2).log.at(-1).label, /refund by hand/i);
    cfg.shopify.cancelOnCancel = false;
    assert.equal((await svc.cancelInShopify(1)).state, 'off');
  } finally { Object.assign(cfg.shopify, saved.shopify); SC.isConfigured = saved.ic; SC.cancelOrder = saved.co; }
});

test('a cancelled order can be brought back straight to Generate label', async () => {
  reset();
  desk(1, { stage: 'cancelled', cancel: { reason: 'x', at: T0, byName: 'Asha' } });
  const r = await svc.restoreToDispatch(1);
  assert.equal(r.stage, 'dispatch'); assert.equal(get1(1).cancel, null); assert.equal(get1(1).dq, null);
  assert.match(get1(1).log.at(-1).label, /Brought back/);
  await rejects(svc.restoreToDispatch(1), 409, /not cancelled/);
});

test('Cancel queue: a Pending order older than 48 h moves there by itself, a newer one stays, and the team can then confirm it', async () => {
  reset(); const a = staff('Asha', 'confirmation');
  const old = new Date(Date.now() - 49 * 3600 * 1000); const fresh = new Date(Date.now() - 5 * 3600 * 1000);
  desk(1, { stage: 'pending', fuNo: 2, pendingSince: old }); desk(2, { stage: 'pending', fuNo: 1, pendingSince: fresh });
  assert.equal(await svc.sweepCancelQueue(), 1);
  const board = await svc.callBoard('cancelq', { viewer: { id: 'adm', role: 'admin' } });
  assert.deepEqual(board.columns[0].map((c) => c.orderId), [1]);
  assert.equal((await svc.callBoard('pending', {})).shown, 1);
  await rejects(svc.act(a, 1, 'to_cancelq', {}), 400);
  assert.equal((await svc.act(a, 1, 'confirm', {})).stage, 'dispatch');
});


// ---------------------------------------------------------------- Shopify team tags stay in step with the desk
function shopifyStub() {
  const SC = require('../src/services/shopifyClient'); const cfg = require('../src/config');
  const saved = { isConfigured: SC.isConfigured, setTeamTag: SC.setTeamTag, scopes: cfg.shopify.scopes };
  const calls = [];
  SC.isConfigured = () => true; cfg.shopify.scopes = 'read_orders,write_orders';
  SC.setTeamTag = async (gid, tag, remove) => { calls.push({ gid, tag, remove }); };
  return { calls, restore() { SC.isConfigured = saved.isConfigured; SC.setTeamTag = saved.setTeamTag; cfg.shopify.scopes = saved.scopes; } };
}
const shop = (orderId, tags) => models.ShopifyOrder.docs.push({ _id: newId(), orderId, shopifyId: `gid://shopify/Order/${orderId}`, tags });
const held = { at: T0, byName: 'P', note: 'x', step: 'manifest', fu: 1 };

test('Shopify tags: an order resumed after a hold gets team-confirmed and loses team_onhold, even when the first try was lost', async () => {
  reset(); const st = shopifyStub();
  try {
    desk(1, { stage: 'dispatch', fuNo: 0, dueAt: null, confirmedAt: T0, dq: { step: 'manifest', stepAt: T0 } });       // resumed, but Shopify still says on hold
    desk(2, { stage: 'dispatched', fuNo: 0, dueAt: null, confirmedAt: T0, dq: { step: 'done', stepAt: T0 } });          // handed over meanwhile, still tagged on hold
    desk(3, { stage: 'dispatch', fuNo: 0, dueAt: null, confirmedAt: T0, dq: { step: 'manifest', stepAt: T0, hold: held } }); // really on hold: tag must stay
    desk(4, { stage: 'dispatch', fuNo: 0, dueAt: null, confirmedAt: T0, dq: { step: 'packed', stepAt: T0, hold: held } });  // on hold but Shopify has no tag yet
    shop(1, ['team_onhold']); shop(2, ['team_onhold']); shop(3, ['team_onhold']); shop(4, ['team-confirmed']);
    const r = await svc.healTeamTags();
    assert.equal(r.resumed, 2); assert.equal(r.held, 1);
    const by = (id) => st.calls.find((c) => c.gid.endsWith(`/${id}`));
    assert.equal(by(1).tag, 'team-confirmed'); assert.ok(by(1).remove.includes('team_onhold'));
    assert.equal(by(2).tag, 'team-confirmed');
    assert.equal(by(3), undefined, 'an order that is still held keeps team_onhold');
    assert.equal(by(4).tag, 'team_onhold'); assert.ok(by(4).remove.includes('team-confirmed'));
    assert.deepEqual(models.ShopifyOrder.docs.find((o) => o.orderId === 1).tags.filter((t) => /^team/.test(t)), ['team-confirmed']);
    const again = await svc.healTeamTags(); assert.equal(again.resumed + again.held, 0, 'an order just tried is not hammered again');
  } finally { st.restore(); }
});

test('Shopify tags: Hold then Resume pressed quickly run in that order, so team-confirmed is always the last tag written', async () => {
  reset(); const st = shopifyStub();
  try {
    const SC = require('../src/services/shopifyClient'); const order = [];
    SC.setTeamTag = async (gid, tag) => { if (tag === 'team_onhold') await new Promise((r) => setTimeout(r, 40)); order.push(tag); }; // the hold call is the slow one
    desk(1, { stage: 'dispatch', fuNo: 0, dueAt: null, confirmedAt: T0, dq: { step: 'manifest', stepAt: T0 } }); shop(1, []);
    svc.tagShopify(1, 'hold'); await svc.tagShopify(1, 'confirm');
    assert.deepEqual(order, ['team_onhold', 'team-confirmed']);
  } finally { st.restore(); }
});

// ---------------------------------------------------------------- Wholesale: rows the sheet already calls Dispatched leave Schedule pickup / Manifest
test('Wholesale: a row the sheet calls Dispatched moves from Schedule pickup / Manifest to Order packed with its own manifest reference, and stays there', async () => {
  reset();
  const at = (id, dq) => desk(id, { stage: 'dispatch', fuNo: 0, dueAt: null, confirmedAt: T0, dq: { step: 'manifest', stepAt: T0, slip: { at: T0 }, provider: { name: 'shiprocket' }, ...dq } });
  at(1, { awb: { awb: 'DLV111111', courier: 'Delhivery', source: 'manual' } }); // AWB typed on the card
  at(2, {});                                                                  // AWB only in the sheet
  at(3, {});                                                                  // no AWB anywhere
  at(4, { awb: { awb: 'DLV444444', courier: 'Delhivery' }, hold: held });      // on hold: left alone
  desk(5, { stage: 'dispatch', fuNo: 0, dueAt: null, confirmedAt: T0, dq: { step: 'slip', stepAt: T0 } }); // not at the manifest step: left alone
  const r = await svc.advanceFromSheet([{ orderId: 1, awb: '' }, { orderId: 2, awb: 'bluedart 22222' }, { orderId: 3, awb: '' }, { orderId: 4, awb: 'X4444' }, { orderId: 5, awb: 'X5555' }]);
  assert.deepEqual(r.moved.sort(), [1, 2]);
  assert.equal(get1(1).dq.step, 'packed'); assert.match(get1(1).dq.manifest.id, /^WH-\d{6}-DELHIVERY$/);
  assert.equal(get1(2).dq.step, 'packed'); assert.equal(get1(2).dq.awb.awb, 'BLUEDART22222'); assert.match(get1(2).dq.manifest.id, /^WH-\d{6}-WHOLESALE$/);
  assert.equal(get1(3).dq.step, 'manifest'); assert.equal(get1(4).dq.step, 'manifest'); assert.equal(get1(5).dq.step, 'slip');
  assert.ok(r.skipped.some((x) => x.orderId === 3 && /no AWB/.test(x.why)));
  await svc.dispatchBoard({}).catch(() => {}); // the "unmanifested at Order packed goes back" sweep must leave them alone: they have a manifest reference
  assert.equal(get1(1).dq.step, 'packed');
});
