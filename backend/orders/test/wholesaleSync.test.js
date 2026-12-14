const test = require('node:test');
const assert = require('node:assert/strict');
const W = require('../src/lib/wholesale');
const { apply } = require('../src/services/wholesaleSync');
const ROWS = require('./wholesale.sample.json');

// A tiny in-memory stand-in for the four collections the sync writes to.
function fakeModels() {
  const mk = (keyOf) => {
    const docs = new Map();
    const matchIn = (f, d) => Object.entries(f).every(([k, v]) => (v && v.$in ? v.$in.includes(d[k]) : d[k] === v));
    const api = {
      docs,
      find: (f = {}) => { const out = [...docs.values()].filter((d) => matchIn(f, d)); const q = { select: () => q, lean: async () => out.map((d) => ({ ...d })) }; return q; },
      async bulkWrite(ops) { for (const { updateOne: u } of ops) api._up(u.filter, u.update, u.upsert); },
      async updateMany(f, upd) { for (const d of docs.values()) if (matchIn(f, d)) Object.assign(d, upd.$set); },
      async updateOne(f, upd, o = {}) { return api._up(f, upd, o.upsert); },
      _up(f, upd, upsert) {
        const key = keyOf(f); let d = docs.get(key); let created = false;
        if (!d) { if (!upsert) return { upsertedCount: 0 }; d = { ...f }; created = true; docs.set(key, d); Object.assign(d, upd.$setOnInsert || {}); }
        Object.assign(d, upd.$set || {});
        return { upsertedCount: created ? 1 : 0 };
      },
      countDocuments: async () => docs.size,
    };
    return api;
  };
  return { WholesaleOrder: mk((f) => f.sheetRow), WholesaleCustomer: mk((f) => f.key), ShopifyOrder: mk((f) => f.orderId), DeskOrder: mk((f) => f.orderId) };
}

test('first sync: every row stored, names stored once, open complete rows join the Dispatch queue', async () => {
  const models = fakeModels();
  const { entries } = W.parseRows(ROWS);
  const assigned = [];
  const r = await apply(entries, { now: new Date('2026-12-14T05:00:00Z'), models, autoAssign: async (o) => assigned.push(o) });
  assert.equal(r.rows, 9);
  assert.equal(models.WholesaleOrder.docs.size, 9);
  // customers: one per name
  assert.equal(models.WholesaleCustomer.docs.size, new Set(entries.map((e) => e.customerKey)).size);
  assert.equal(models.WholesaleCustomer.docs.get('neena ji').name, 'Neena Ji');
  // queue: Lekha (row 8) and Sonal Puri (row 11); Rahul sir (row 6) has nothing to send yet
  assert.deepEqual([...models.DeskOrder.docs.keys()].sort((a, b) => a - b), [8, 11]);
  assert.equal(models.DeskOrder.docs.get(8).stage, 'dispatch');
  assert.equal(models.ShopifyOrder.docs.get(8).total, 929);
  assert.equal(models.WholesaleOrder.docs.get(8).queued, true);
  assert.equal(models.WholesaleOrder.docs.get(3).queued, false); // Delivered: never queued
  assert.equal(r.queuedNow, 2);
  assert.deepEqual(assigned[0].orderIds.sort((a, b) => a - b), [8, 11]);
});

test('syncing again changes nothing and never adds an order twice', async () => {
  const models = fakeModels();
  const { entries } = W.parseRows(ROWS);
  await apply(entries, { models });
  const deskBefore = JSON.stringify([...models.DeskOrder.docs.values()]);
  const r = await apply(entries, { models });
  assert.equal(r.queuedNow, 0);
  assert.equal(JSON.stringify([...models.DeskOrder.docs.values()]), deskBefore);
});

test('an incomplete row joins the queue once its address and amount are filled in', async () => {
  const models = fakeModels();
  const first = W.parseRows(ROWS).entries;
  await apply(first, { models });
  assert.equal(models.DeskOrder.docs.has(6), false); // "Rahul sir" is row 6 in the sample: nothing to send yet
  const edited = JSON.parse(JSON.stringify(ROWS));
  edited[5][3] = '12 MG Road, Pune'; edited[5][4] = '411001'; edited[5][5] = '9876543210'; edited[5][6] = '1500';
  const r = await apply(W.parseRows(edited).entries, { models });
  assert.equal(r.queuedNow, 1);
  assert.equal(models.DeskOrder.docs.get(6).stage, 'dispatch');
  assert.equal(models.ShopifyOrder.docs.get(6).customer.phone, '9876543210');
});

test('a row removed from the sheet is marked, never deleted; its customer name stays stored', async () => {
  const models = fakeModels();
  const all = W.parseRows(ROWS).entries;
  await apply(all, { models });
  await apply(all.filter((e) => e.name !== 'Neena Ji'), { models });
  assert.equal(models.WholesaleOrder.docs.get(3).removed, true);
  assert.ok(models.WholesaleCustomer.docs.has('neena ji'));
});

test('an address fixed in the sheet while the order waits in the queue updates its card', async () => {
  const models = fakeModels();
  await apply(W.parseRows(ROWS).entries, { models });
  const edited = JSON.parse(JSON.stringify(ROWS));
  edited[7][3] = 'Corrected address, Bengaluru 560078'; // Lekha, row 8
  await apply(W.parseRows(edited).entries, { models });
  assert.match(models.ShopifyOrder.docs.get(8).address.line1, /Corrected address/);
});

test('a queued order the team already moved on is not touched by the sheet', async () => {
  const models = fakeModels();
  await apply(W.parseRows(ROWS).entries, { models });
  models.DeskOrder.docs.get(8).stage = 'dispatched'; // handed over by the packing team
  const edited = JSON.parse(JSON.stringify(ROWS));
  edited[7][3] = 'Changed after dispatch'; // Lekha, row 8
  await apply(W.parseRows(edited).entries, { models });
  assert.equal(models.DeskOrder.docs.get(8).stage, 'dispatched');
  assert.doesNotMatch(models.ShopifyOrder.docs.get(8).address.line1, /Changed after dispatch/);
});

test('the queue documents are valid for the real schemas and the Dispatch board can draw them', () => {
  const { DeskOrder, ShopifyOrder, WholesaleOrder, WholesaleCustomer } = require('../src/models');
  const D = require('../src/lib/desk');
  const { cardOf } = require('../src/services/deskService');
  const lekha = W.parseRows(ROWS).entries.find((e) => e.name === 'Lekha');
  const now = new Date('2026-12-14T05:00:00Z');
  assert.equal(new ShopifyOrder(W.shopDoc(lekha, now)).validateSync(), undefined);
  assert.equal(new DeskOrder(W.deskDoc(lekha, now)).validateSync(), undefined);
  const { queueable, ...orderDoc } = lekha; // eslint-disable-line no-unused-vars
  assert.equal(new WholesaleOrder({ ...orderDoc, syncedAt: now, firstSeenAt: now }).validateSync(), undefined);
  assert.equal(new WholesaleCustomer({ key: 'lekha', name: 'Lekha', phones: ['9844469690'], orders: 1, totalAmount: 929 }).validateSync(), undefined);
  const card = cardOf(new DeskOrder(W.deskDoc(lekha, now)).toObject(), new ShopifyOrder(W.shopDoc(lekha, now)).toObject(), { ...D.DEFAULT_CONFIG, labels: {} }, null);
  assert.equal(card.orderName, 'WH-8');
  assert.equal(card.name, 'Lekha');
  assert.equal(card.total, 929);
  assert.equal(card.collect, 0); // prepaid: nothing to collect on delivery
  assert.match(card.address, /Bengaluru/);
  assert.equal(card.stage, 'dispatch');
});
