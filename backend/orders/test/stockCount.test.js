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

test('dispatches come off the office; transfers, receipts and returns add up', () => {
  const c = S.newCount({ opening: opening() }, 'A');
  c.moves.push(S.newMove({ type: 'transfer', key: 'aries', qty: 20 }, 'A'), S.newMove({ type: 'received_warehouse', key: 'aries', qty: 5 }, 'A'));
  const line = (title, quantity) => ({ title, quantity });
  const r = S.summarise(c, [{ items: [line('Aries Zodiac Bracelet', 2), line('Tarot Deck', 1)] }], [{ items: [line('Aries Zodiac Bracelet', 1)] }]);
  const aries = r.rows.find((x) => x.key === 'aries');
  assert.deepEqual([aries.warehouse, aries.office, aries.total], [127, 25, 152]);
  assert.deepEqual(r.notTracked, [{ title: 'Tarot Deck', qty: 1 }]);
  assert.deepEqual(r.low.map((x) => x.key), ['pisces', 'cancer', 'aries']);
});

test('bad input is refused', () => {
  assert.throws(() => S.newCount({ opening: {} }));
  assert.throws(() => S.newMove({ type: 'transfer', key: 'aries', qty: -1 }));
  assert.throws(() => S.newMove({ type: 'correct_office', key: 'aries', qty: -1 }), /why/);
  assert.equal(S.newMove({ type: 'correct_office', key: 'aries', qty: -1, note: 'broken' }).qty, -1);
});
