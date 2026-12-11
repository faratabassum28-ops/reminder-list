const test = require('node:test'); const assert = require('node:assert/strict');
const D = require('../src/lib/doubleAwb');
const so = (id, ch, awb, extra = {}) => ({ id, channel_order_id: ch, status: 'PICKUP SCHEDULED', created_at: '2026-12-06 09:12:44', shipments: awb ? [{ id: id + 1, awb, courier: 'Delhivery' }] : [], ...extra });

test('two Shiprocket orders with the same number that both got an AWB = twin_orders', () => {
  const rows = D.fromShiprocket([so(1, '1874', 'A1'), so(2, '#1874', 'A2'), so(3, '1875', 'B1')]);
  assert.deepEqual([...new Set(rows.map((r) => r.orderId))], ['1874']); assert.equal(rows.length, 2); assert.ok(rows.every((r) => r.kind === 'twin_orders' && r.count === 2));
  assert.equal(rows[0].createdAtIST, '2026-12-06 09:12'); assert.equal(rows[0].hourIST, 9);
});
test('a twin WITHOUT an AWB is not a double AWB', () => assert.equal(D.fromShiprocket([so(1, '1874', 'A1'), so(2, '1874', '')]).length, 0));
test('one order, two different AWBs on its shipments = multi_awb; the same AWB twice is fine', () => {
  const o = so(5, '1900', 'X1'); o.shipments.push({ id: 9, awb: 'X2', courier: 'Bluedart' });
  const rows = D.fromShiprocket([o]); assert.equal(rows.length, 2); assert.equal(rows[0].kind, 'multi_awb');
  const same = so(6, '1901', 'Y1'); same.shipments.push({ id: 10, awb_code: 'Y1' }); assert.equal(D.fromShiprocket([same]).length, 0);
});
test('-C replacement orders are different orders, not doubles of the original', () => assert.equal(D.fromShiprocket([so(1, '1300', 'A1'), so(2, '1300-C', 'A2')]).length, 0));
test('AWB saved on the dispatch card differs from the live one; same AWB in different case is fine', () => {
  const rows = D.fromLocal({ desk: [{ orderId: 10, dq: { awb: { awb: 'AAA1' } } }, { orderId: 11, dq: { awb: { awb: 'bbb2' } } }], shipments: [{ orderId: 10, awb: 'AAA2', provider: 'shiprocket' }, { orderId: 11, awb: 'BBB2' }] });
  assert.equal(rows.length, 2); assert.ok(rows.every((r) => r.orderId === '10' && r.kind === 'saved_differs'));
});
test('Shopify holding 2 different tracking numbers', () => {
  const rows = D.fromLocal({ shopify: [{ orderId: 20, tracking: [{ number: 'T1' }, { number: 'T2' }] }, { orderId: 21, tracking: [{ number: 'T1' }, { number: 'T1' }] }] });
  assert.equal(rows.length, 2); assert.ok(rows.every((r) => r.orderId === '20'));
});
test('summary counts orders and hours; CSV escapes and has a header', () => {
  const rows = D.fromShiprocket([so(1, '1874', 'A1', { status: 'NEW, "x"' }), so(2, '1874', 'A2')]); const s = D.summarise(rows);
  assert.equal(s.orders, 1); assert.deepEqual(s.byKind, { twin_orders: 1 }); assert.equal(s.byHour[9], 2);
  const csv = D.toCsv(rows); assert.match(csv, /^orderId,kind/); assert.match(csv, /"NEW, ""x"""/);
});
test('India time: a UTC stamp is shifted +5:30', () => assert.equal(D.istStamp('2026-12-06T03:30:00Z').text, '2026-12-06 09:00'));
