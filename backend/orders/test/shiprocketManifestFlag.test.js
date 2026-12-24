const test = require('node:test');
const assert = require('node:assert/strict');
const { manifestOnOrder } = require('../src/lib/shiprocketManifest');

test('an order Shiprocket marks as manifested counts, even with no print link', () => {
  const o = { status: 'PICKUP BOOKED', manifest_generated: true, manifest_id: 'MANIFEST-0144' };
  assert.deepEqual(manifestOnOrder(o, 'PICKUP BOOKED'), { generated: true, id: 'MANIFEST-0144' });
  assert.equal(manifestOnOrder({ shipments: [{ manifest_generated: true, manifest_id: 'M-1' }] }, 'PICKUP BOOKED').id, 'M-1');
});

test('no flag, or a dead shipment, does not count', () => {
  assert.equal(manifestOnOrder({ manifest_id: 'M-1' }, 'PICKUP BOOKED').generated, false);
  assert.equal(manifestOnOrder({ manifest_generated: false }, 'PICKUP BOOKED').generated, false);
  assert.equal(manifestOnOrder({ manifest_generated: true }, 'CANCELED').generated, false);
  assert.equal(manifestOnOrder({ manifest_generated: true }, 'RTO INITIATED').generated, false);
});
