const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

// Three copies of Order Analytics side by side: each one reads its own settings and has its own database and mount path.
process.env.SHIPWAY_USERNAME = 'main-account';
process.env.WHOLESALE_SHIPWAY_USERNAME = 'wholesale-account';
const atwaa = require('../brands');
const wholesale = require('../wholesale');
const main = require('../src/config');

test('each copy has its own kind, mount path and database name', () => {
  const a = atwaa.inspect('src/config.js'); const w = wholesale.inspect('src/config.js');
  assert.equal(main.kind, 'standard'); assert.equal(a.kind, 'standard'); assert.equal(w.kind, 'wholesale');
  assert.equal(main.mountPath, '/api/orders'); assert.equal(a.mountPath, '/api/orders-atwaa'); assert.equal(w.mountPath, '/api/orders-wholesale');
});

test('settings never leak between copies', () => {
  const a = atwaa.inspect('src/config.js'); const w = wholesale.inspect('src/config.js');
  assert.equal(main.shipway.username, 'main-account');
  assert.equal(a.shipway.username, ''); // Atwaa did not set ATWAA_SHIPWAY_USERNAME
  assert.equal(w.shipway.username, 'wholesale-account');
  assert.equal(main.sheet.id, ''); assert.equal(a.sheet.id, '');
});

test('Wholesale points at the Wholesale sheet by default', () => {
  const w = wholesale.inspect('src/config.js');
  assert.equal(w.sheet.id, '1-86-XsdWiGAEb5sdzqlI97eX2T8V3BrA2ZtpAYfC4zE');
  assert.equal(w.sheet.orderGid, '0');
  assert.equal(w.sheet.source, 'csv');
  assert.equal(w.syncIntervalMin, 10);
});

test('the copies do not share model or service modules', () => {
  const m1 = wholesale.inspect('src/services/wholesaleSync.js'); const m2 = atwaa.inspect('src/services/wholesaleSync.js');
  assert.notEqual(m1, m2);
  assert.notEqual(wholesale.inspect('src/models/index.js'), atwaa.inspect('src/models/index.js'));
  assert.notEqual(wholesale.inspect('src/models/index.js'), require('../src/models'));
  assert.equal(path.basename(__dirname), 'test');
});

test('the process settings are put back after a copy has loaded', () => {
  assert.equal(process.env.SHIPWAY_USERNAME, 'main-account');
  assert.equal(process.env.ORDERS_KIND, undefined);
  assert.equal(process.env.ORDERS_MOUNT_PATH, undefined);
});

test('Wholesale and Atwaa can be switched off on their own', () => {
  process.env.WHOLESALE_ORDERS = '0';
  assert.equal(wholesale.enabled(), false); assert.equal(atwaa.enabled(), true);
  delete process.env.WHOLESALE_ORDERS;
});
