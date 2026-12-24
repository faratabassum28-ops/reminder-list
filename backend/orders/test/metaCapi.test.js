const test = require('node:test');
const assert = require('node:assert');
const M = require('../src/lib/metaCapi');
const { normalizeMarketing } = require('../src/lib/shopifyMap');

const now = new Date('2026-12-23T12:00:00Z');
const shop = {
  orderId: 1300, total: 1499, currency: 'INR', createdAt: new Date('2026-12-18T10:00:00Z'),
  customer: { name: 'Asha  R. Kumar', email: ' Asha@Example.COM ', phone: '098765 43210' },
  address: { city: 'New Delhi', state: 'Delhi', zip: '110 001', country: 'India', phone: '+91 98765-43210' },
  marketing: { fbclid: 'AbC123', extra: [] },
};
const shipment = { statusAt: new Date('2026-12-22T09:30:00Z') };

test('phone numbers get the country code and lose symbols', () => {
  assert.equal(M.phone('098765 43210'), '919876543210');
  assert.equal(M.phone('+91 98765-43210'), '919876543210');
  assert.equal(M.phone('919876543210'), '919876543210');
  assert.equal(M.phone('+1 (415) 555-0100'), '14155550100');
  assert.equal(M.phone('12345'), '');
});

test('the event hashes personal details and keeps the click id readable', () => {
  const e = M.buildEvent({ shop, shipment }, { eventName: 'OrderDelivered', now });
  assert.equal(e.event_name, 'OrderDelivered');
  assert.equal(e.event_id, 'delivered-1300');
  assert.equal(e.action_source, 'system_generated');
  assert.equal(e.event_time, Math.floor(shipment.statusAt.getTime() / 1000));
  assert.deepEqual(e.user_data.em, [M.sha('asha@example.com')]);
  assert.deepEqual(e.user_data.ph, [M.sha('919876543210')]); // the two spellings collapse into one
  assert.deepEqual(e.user_data.fn, [M.sha('asha')]);
  assert.deepEqual(e.user_data.ln, [M.sha('kumar')]);
  assert.deepEqual(e.user_data.ct, [M.sha('newdelhi')]);
  assert.deepEqual(e.user_data.country, [M.sha('in')]);
  assert.equal(e.user_data.fbc, `fb.1.${shop.createdAt.getTime()}.AbC123`);
  assert.deepEqual(e.custom_data, { currency: 'INR', value: 1499, order_id: '1300' });
  assert.ok(!/asha|kumar|9876543210|delhi/i.test(JSON.stringify(e)));
});

test('a -C balance order reports the full value of the original order', () => {
  const e = M.buildEvent({ shop: { ...shop, orderId: 10001300, total: 999 }, base: shop, shipment }, { eventName: 'OrderDelivered', now });
  assert.equal(e.custom_data.value, 1499);
  assert.equal(e.event_id, 'delivered-1300');
});

test('orders Meta would refuse or could not match are held back', () => {
  assert.equal(M.blocker(shop, shipment, now), '');
  assert.equal(M.blocker(null, shipment, now), 'no_shopify_order');
  assert.equal(M.blocker({ ...shop, test: true }, shipment, now), 'test_order');
  assert.equal(M.blocker(shop, {}, now), 'no_delivery_time');
  assert.equal(M.blocker(shop, { statusAt: new Date('2026-12-15T00:00:00Z') }, now), 'too_old');
  assert.equal(M.blocker({ ...shop, customer: {}, address: {} }, shipment, now), 'no_phone_or_email');
});

test('the click id is read from the landing page address', () => {
  assert.equal(normalizeMarketing([{ key: 'landing_page_url', value: 'https://x.in/products/a?utm_source=fb&fbclid=IwAr_Zz9' }]).fbclid, 'IwAr_Zz9');
});
