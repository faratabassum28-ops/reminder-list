const test = require('node:test');
const assert = require('node:assert/strict');
const W = require('../src/lib/wholesale');

// Rows copied from the real Wholesale sheet (shortened).
const ROWS = require('./wholesale.sample.json');

test('amounts: sums, notes after the number, commas', () => {
  assert.equal(W.parseAmount('13323+827'), 14150);
  assert.equal(W.parseAmount('1200 ( for shipping label)'), 1200);
  assert.equal(W.parseAmount('₹ 4,267'), 4267);
  assert.equal(W.parseAmount(''), 0);
  assert.equal(W.parseAmount('-'), 0);
});

test('phones: first valid mobile, a typed name is not a phone', () => {
  assert.equal(W.parsePhone('94313 53817'), '9431353817');
  assert.equal(W.parsePhone('+91 80081 90122'), '8008190122');
  assert.equal(W.parsePhone('8299153658/ 9305007219'), '8299153658');
  assert.equal(W.parsePhone('Swati Phadnis'), '');
});

test('customer key: same person, same key', () => {
  assert.equal(W.customerKey('Neena Ji'), W.customerKey('  neena   ji '));
  assert.notEqual(W.customerKey('Kiran ji'), W.customerKey('Neena Ji'));
});

test('status words', () => {
  assert.equal(W.statusKind(''), 'open');
  assert.equal(W.statusKind('\u200b'), 'open'); // a zero-width space left in the cell
  assert.equal(W.statusKind('Delivered'), 'delivered');
  assert.equal(W.statusKind('Dispatched'), 'dispatched');
  assert.equal(W.statusKind('Cancelled'), 'cancelled');
  assert.equal(W.statusKind('Packing'), 'open');
});

test('reads the sheet: finds the header row under the title, keys orders by sheet row', () => {
  const { headerRow, entries } = W.parseRows(ROWS);
  assert.equal(headerRow, 2);
  assert.equal(entries.length, 9); // the empty last row is skipped; "Rahul sir" is kept (no amount yet)
  const neena = entries[0];
  assert.equal(neena.sheetRow, 3);
  assert.equal(neena.name, 'Neena Ji');
  assert.equal(neena.amount, 5271);
  assert.equal(neena.statusKind, 'delivered');
  assert.equal(neena.feedback, 'Neena ji has complained');
  const swati = entries[1];
  assert.equal(swati.phone, '');
  assert.match(swati.address, /Vadodara/);
  assert.ok(!swati.address.includes('\n'));
  assert.equal(entries[2].amount, 14150);
});

test('which rows join the Dispatch queue: open and complete only', () => {
  const { entries } = W.parseRows(ROWS);
  const q = W.toQueue(entries).map((e) => e.name);
  assert.deepEqual(q, ['Lekha', 'Sonal Puri']); // Rahul sir has no amount/address; Delivered / Dispatched rows are done
  const rahul = entries.find((e) => e.name === 'Rahul sir');
  assert.deepEqual(rahul.missing, ['amount', 'address']);
  assert.equal(W.liveStatus(rahul, null).key, 'incomplete');
  assert.equal(W.toQueue(entries, new Set([entries.find((e) => e.name === 'Lekha').sheetRow])).length, 1); // already there: not added twice
  assert.deepEqual(entries.find((e) => e.name === 'Vanshita').missing, ['address']); // "-" is not an address
});

test('the queue entry matches what the Dispatch board reads', () => {
  const lekha = W.parseRows(ROWS).entries.find((e) => e.name === 'Lekha');
  const now = new Date('2026-12-14T05:00:00Z');
  const shop = W.shopDoc(lekha, now); const desk = W.deskDoc(lekha, now);
  assert.equal(shop.orderId, desk.orderId);
  assert.equal(shop.name, 'WH-8'); // row 8 of the sample sheet
  assert.equal(shop.total, 929);
  assert.equal(shop.financialStatus, 'paid'); // prepaid: nothing to collect on delivery
  assert.equal(shop.customer.phone, '9844469690');
  assert.equal(shop.address.zip, '560078');
  assert.equal(desk.stage, 'dispatch');
  assert.equal(desk.dq, undefined); // no dq = first step (Generate label)
});

test('live status: the desk wins once the order is in the queue', () => {
  const o = { statusKind: 'open', missing: [] };
  assert.equal(W.liveStatus(o, null).key, 'new');
  assert.deepEqual(W.liveStatus(o, { stage: 'dispatch' }), { key: 'queue', label: 'In Dispatch queue', step: 'slip' });
  assert.equal(W.liveStatus(o, { stage: 'dispatch', dq: { step: 'packed', hold: { at: new Date() } } }).key, 'hold');
  assert.equal(W.liveStatus(o, { stage: 'dispatched' }).key, 'dispatched');
  assert.equal(W.liveStatus({ statusKind: 'delivered', missing: [] }, null).key, 'delivered');
});

test('a tab without Name and Amount columns is refused', () => {
  assert.throws(() => W.parseRows([['Date', 'Thing'], ['1', '2']]), /Wholesale sheet/);
});
