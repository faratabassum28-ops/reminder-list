const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../src/lib/stockCount');

const opening = () => Object.fromEntries(S.ITEMS.map((i) => [i.key, i.suggested]));

test('matches the real Shopify bracelet titles, and only bracelets', () => {
  for (const i of S.ITEMS) assert.equal(S.matchItem(` ${i.name} (x) Zodiac Bracelet - Amethyst & Tiger Eye`), i.key);
  assert.equal(S.matchItem('Tarot Deck'), null);
  assert.equal(S.matchItem('Leo poster'), null);
  assert.equal(S.matchItem('Leo and Libra bracelet set'), null);
  assert.equal(S.matchItem('Zodiac Bracelet', 'Virgo'), 'virgo');
});

const START = new Date('2026-12-27T06:00:00Z');
const later = new Date('2026-12-28T04:00:00Z');
const earlier = new Date('2026-12-20T04:00:00Z');
const order = (orderId, extra = {}) => ({ orderId, createdAt: later, tags: [], items: [{ title: 'Aries Zodiac Bracelet', quantity: 1, orderedQuantity: 1 }], ...extra });
const run = (orders, extra = {}) => {
  const c = { ...S.newCount({ opening: opening() }, 'A', START), ...extra };
  return S.summarise(c, orders, { now: later, todayFrom: new Date('2026-12-27T18:30:00Z') }).rows.find((x) => x.key === 'aries');
};

test('risk tags are not returns', () => {
  for (const t of ['rto_prediction_high', 'rto_prediction_very-high', 'High RTO', 'fastrr']) assert.equal(S.readTag(t), null);
  assert.equal(S.readTag('RTO Initiated'), 'rto_coming');
  assert.equal(S.readTag('RTO_DELIVERED'), 'rto_back');
  assert.equal(S.readTag('In Transit'), 'sent');
});

test('fulfilled after the start comes off; before the start does not', () => {
  assert.equal(run([order(1, { shipLive: true, shippedAt: later })]).office, 5);
  assert.equal(run([order(2, { createdAt: earlier, shipLive: true, shippedAt: earlier })]).office, 6);
  const waiting = run([order(3)]);
  assert.deepEqual([waiting.office, waiting.today, waiting.waiting], [6, 1, 1]);
});

test('cancelled: restocked only if it never left', () => {
  const never = run([order(1, { cancelledAt: later, shipLive: false })]);
  assert.deepEqual([never.office, never.expected], [6, 0]);
  const gone = run([order(2, { cancelledAt: later, shipLive: true, shippedAt: later, items: [{ title: 'Aries Zodiac Bracelet', quantity: 0, orderedQuantity: 1 }] })]);
  assert.deepEqual([gone.office, gone.expected], [5, 1]);
});

test('RTO: expected until delivered back', () => {
  const coming = run([order(1, { shippedAt: later, shipLive: true, tags: ['RTO initiated'] })]);
  assert.deepEqual([coming.office, coming.expected, coming.returned], [5, 1, 0]);
  const back = run([order(1, { shippedAt: later, shipLive: true, tags: ['RTO initiated', 'RTO delivered'] })]);
  assert.deepEqual([back.office, back.expected, back.returned], [6, 0, 1]);
  const oldOne = order(2, { createdAt: earlier, shippedAt: earlier, tags: ['RTO delivered'] });
  assert.equal(run([oldOne]).office, 7);
  assert.equal(run([oldOne], { oldReturns: [2] }).office, 6);
});

test('bad input is refused', () => {
  assert.throws(() => S.newCount({ opening: {} }));
  assert.throws(() => S.newMove({ type: 'transfer', key: 'aries', qty: -1 }));
  assert.throws(() => S.newMove({ type: 'correct_office', key: 'aries', qty: -1 }), /why/);
  assert.equal(S.newMove({ type: 'correct_office', key: 'aries', qty: -1, note: 'broken' }).qty, -1);
});
