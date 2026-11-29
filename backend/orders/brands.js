// A second, completely separate copy of Order Analytics for the "Atwaa Orders" brand.
//
// "MySoulOrders" is the normal instance (./index.js). Atwaa gets the SAME code but its own world:
//   - its own database          ATWAA_DB_NAME (default "atwaa_orders"), or ATWAA_MONGO_URI for a separate cluster
//   - its own (empty) settings  nothing is copied from MySoulOrders; the Settings page starts fresh
//   - its own integrations      blank until you fill the ATWAA_* variables (ATWAA_SHEET_ID, ATWAA_SHOPIFY_SHOP,
//                               ATWAA_SHOPIFY_CLIENT_ID, ATWAA_SHOPIFY_CLIENT_SECRET, ATWAA_SHIPWAY_USERNAME,
//                               ATWAA_SHIPWAY_LICENSE_KEY, ATWAA_SHIPROCKET_EMAIL, ATWAA_SHIPROCKET_PASSWORD, ATWAA_CRON_SECRET ...)
//   - its own background jobs   OFF until ATWAA_SYNC=1 (nothing to sync yet)
//
// How the copy stays separate: every file under ./src is loaded a second time into a private module cache, so the two brands never
// share models, settings, sync locks or tokens. Anything outside ./src (mongoose, express, npm packages) is shared as usual.
// Because it is the same code, every future change to Order Analytics shows up in both brands automatically.
const Module = require('module');
const path = require('path');

const ROOT = __dirname;
const SRC = path.join(ROOT, 'src');
const BRAND = 'atwaa';

// Setting names that Order Analytics reads at start-up. For Atwaa each one comes from ATWAA_<NAME> (blank if not set),
// so MySoulOrders' sheet, Shopify store, Shipway and Shiprocket accounts can never leak into the Atwaa copy.
const OWN_SETTINGS = [
  'SHEET_ID', 'SHEET_ORDER_TAB', 'SHEET_MASTER_TAB', 'SHEET_SOURCE', 'SHEET_ORDER_GID', 'SHEET_MASTER_GID',
  'GOOGLE_SERVICE_ACCOUNT_FILE', 'GOOGLE_SERVICE_ACCOUNT_JSON', 'SYNC_INTERVAL_MIN',
  'SHOPIFY_SHOP', 'SHOPIFY_CLIENT_ID', 'SHOPIFY_CLIENT_SECRET', 'SHOPIFY_API_VERSION', 'SHOPIFY_SCOPES', 'SHOPIFY_EXPIRING_TOKENS', 'SHOPIFY_SYNC_INTERVAL_MIN',
  'SHIPWAY_USERNAME', 'SHIPWAY_LICENSE_KEY', 'SHIPWAY_API_BASE', 'SHIPWAY_ORDER_ID_FORMAT', 'SHIPWAY_MANIFEST_PATH', 'SHIPWAY_CANCEL_PATH', 'SHIPWAY_CANCEL_ON_TEAM_CANCEL', 'SHIPWAY_SYNC_INTERVAL_MIN',
  'SHIPROCKET_EMAIL', 'SHIPROCKET_PASSWORD', 'SHIPROCKET_API_BASE', 'SHIPROCKET_SYNC_INTERVAL_MIN',
  'FLOW_VIDEO_ENABLED', 'CRON_SECRET', 'CRON_MIN_AGE_MIN',
];

const cache = new Map(); // filename -> Module, private to this brand
const originalRequire = Module.prototype.require;

// Files inside ./src that belong to the brand get loaded into the brand's own cache (also for lazy require() calls made later).
const inBrandTree = (file) => file === path.join(ROOT, 'index.js') || file.startsWith(SRC + path.sep);

Module.prototype.require = function patchedRequire(id) {
  if (this.__brand === BRAND && typeof id === 'string' && (id.startsWith('./') || id.startsWith('../'))) {
    const file = Module._resolveFilename(id, this);
    if (path.isAbsolute(file) && inBrandTree(file)) return loadOwn(file, this);
  }
  return originalRequire.apply(this, arguments);
};

function loadOwn(file, parent) {
  const hit = cache.get(file);
  if (hit) return hit.exports;
  const m = new Module(file, parent);
  m.filename = file;
  m.paths = Module._nodeModulePaths(path.dirname(file));
  m.__brand = BRAND;
  cache.set(file, m);
  try { m.load(file); } catch (e) { cache.delete(file); throw e; }
  return m.exports;
}

let instance = null;
function atwaa() {
  if (instance) return instance;
  // Start-up settings are read while the files load, so give the copy its own for that moment only, then put the real ones back.
  const keys = [...OWN_SETTINGS, 'ORDERS_DB_NAME', 'ORDERS_MONGO_URI', 'ORDERS_MOUNT_PATH'];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  try {
    for (const k of OWN_SETTINGS) process.env[k] = process.env[`ATWAA_${k}`] || '';
    process.env.ORDERS_DB_NAME = process.env.ATWAA_DB_NAME || 'atwaa_orders';
    process.env.ORDERS_MONGO_URI = process.env.ATWAA_MONGO_URI || '';
    process.env.ORDERS_MOUNT_PATH = '/api/orders-atwaa';
    const fake = new Module(path.join(ROOT, '__atwaa_loader__.js'), module);
    fake.__brand = BRAND;
    fake.filename = fake.id;
    fake.paths = Module._nodeModulePaths(ROOT);
    instance = loadOwn(path.join(ROOT, 'index.js'), fake);
    // The other files are normally loaded on first use. Load them now, while the Atwaa settings are in place.
    preload(SRC);
  } finally {
    for (const k of keys) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  }
  return instance;
}

function preload(dir) {
  const fs = require('fs');
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const f = path.join(dir, e.name);
    if (e.isDirectory()) preload(f);
    else if (e.name.endsWith('.js') && path.relative(SRC, f) !== 'index.js') loadOwn(f, module); // src/index.js is the old stand-alone server: never started here
  }
}

// Same shape as ./index.js, so server.js can mount it the same way.
const enabled = () => process.env.ATWAA_ORDERS !== '0';
module.exports = {
  enabled,
  get publicRouter() { return atwaa().publicRouter; },
  get router() { return atwaa().router; },
  syncTeam: (hubUsers) => atwaa().syncTeam(hubUsers),
  // Background jobs (sheet / Shopify / Shipway sync, follow-up timers) stay off until Atwaa has something to sync.
  start() { if (process.env.ATWAA_SYNC === '1') atwaa().start(); },
};
