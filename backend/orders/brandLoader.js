// Loads a SEPARATE copy of Order Analytics for a brand/workspace ("Atwaa Orders", "Wholesale"), next to the normal one (./index.js).
//
// How a copy stays separate: every file under ./src is loaded a second time into a private module cache, so the copies never
// share models, settings, sync locks or tokens. Anything outside ./src (mongoose, express, npm packages) is shared as usual.
// Because it is the same code, every future change to Order Analytics shows up in every copy automatically.
//
// Each copy gets its own: database, settings (nothing is copied from MySoulOrders), integrations (<PREFIX>_* variables) and background jobs.
const Module = require('module');
const path = require('path');
const fs = require('fs');

const ROOT = __dirname;
const SRC = path.join(ROOT, 'src');

// Setting names that Order Analytics reads at start-up. For a copy each one comes from <PREFIX>_<NAME> (blank, or the copy's default, if not set),
// so MySoulOrders' sheet, Shopify store, Shipway and Shiprocket accounts can never leak into another copy.
const OWN_SETTINGS = [
  'SHEET_ID', 'SHEET_ORDER_TAB', 'SHEET_MASTER_TAB', 'SHEET_SOURCE', 'SHEET_ORDER_GID', 'SHEET_MASTER_GID',
  'GOOGLE_SERVICE_ACCOUNT_FILE', 'GOOGLE_SERVICE_ACCOUNT_JSON', 'SYNC_INTERVAL_MIN',
  'SHOPIFY_SHOP', 'SHOPIFY_CLIENT_ID', 'SHOPIFY_CLIENT_SECRET', 'SHOPIFY_API_VERSION', 'SHOPIFY_SCOPES', 'SHOPIFY_EXPIRING_TOKENS', 'SHOPIFY_SYNC_INTERVAL_MIN',
  'SHIPWAY_USERNAME', 'SHIPWAY_LICENSE_KEY', 'SHIPWAY_API_BASE', 'SHIPWAY_ORDER_ID_FORMAT', 'SHIPWAY_MANIFEST_PATH', 'SHIPWAY_CANCEL_PATH', 'SHIPWAY_CANCEL_ON_TEAM_CANCEL', 'SHIPWAY_SYNC_INTERVAL_MIN',
  'SHIPROCKET_EMAIL', 'SHIPROCKET_PASSWORD', 'SHIPROCKET_API_BASE', 'SHIPROCKET_SYNC_INTERVAL_MIN',
  'META_CAPI_ENABLED', 'META_PIXEL_ID', 'META_CAPI_ACCESS_TOKEN', 'META_CAPI_EVENT_NAME', 'META_CAPI_TEST_CODE', 'META_API_VERSION', 'META_CAPI_INTERVAL_MIN',
  'FLOW_VIDEO_ENABLED', 'CRON_SECRET', 'CRON_MIN_AGE_MIN',
];
const EXTRA_KEYS = ['ORDERS_DB_NAME', 'ORDERS_MONGO_URI', 'ORDERS_MOUNT_PATH', 'ORDERS_KIND'];

const brands = new Map(); // id -> { id, cache: Map(filename -> Module) }
const originalRequire = Module.prototype.require;
const inBrandTree = (file) => file === path.join(ROOT, 'index.js') || file.startsWith(SRC + path.sep);

// One patch for every copy: a module that belongs to a copy (marked with __brand) loads its relative requires into that copy's own cache
// (also for lazy require() calls made later).
if (!Module.prototype.require.__orderBrands) {
  Module.prototype.require = function patchedRequire(id) {
    const b = this.__brand && brands.get(this.__brand);
    if (b && typeof id === 'string' && (id.startsWith('./') || id.startsWith('../'))) {
      const file = Module._resolveFilename(id, this);
      if (path.isAbsolute(file) && inBrandTree(file)) return loadOwn(b, file, this);
    }
    return originalRequire.apply(this, arguments);
  };
  Module.prototype.require.__orderBrands = true;
}

function loadOwn(b, file, parent) {
  const hit = b.cache.get(file);
  if (hit) return hit.exports;
  const m = new Module(file, parent);
  m.filename = file;
  m.paths = Module._nodeModulePaths(path.dirname(file));
  m.__brand = b.id;
  b.cache.set(file, m);
  try { m.load(file); } catch (e) { b.cache.delete(file); throw e; }
  return m.exports;
}

function preload(b, dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const f = path.join(dir, e.name);
    if (e.isDirectory()) preload(b, f);
    else if (e.name.endsWith('.js') && path.relative(SRC, f) !== 'index.js') loadOwn(b, f, module); // src/index.js is the old stand-alone server: never started here
  }
}

// opts: id, prefix (ATWAA), mountPath, defaultDb, kind ('standard' | 'wholesale'), defaults ({ SHEET_ID: ... } used when <PREFIX>_<NAME> is not set),
//       startsByDefault (false: background jobs wait for <PREFIX>_SYNC=1; true: they run unless <PREFIX>_SYNC=0)
function createBrand(opts) {
  const { id, prefix, mountPath, defaultDb, kind = 'standard', defaults = {}, startsByDefault = false } = opts;
  const b = { id, cache: new Map() };
  brands.set(id, b);
  let instance = null;
  function load() {
    if (instance) return instance;
    // Start-up settings are read while the files load, so give the copy its own for that moment only, then put the real ones back.
    const keys = [...OWN_SETTINGS, ...EXTRA_KEYS];
    const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
    try {
      for (const k of OWN_SETTINGS) process.env[k] = process.env[`${prefix}_${k}`] || defaults[k] || '';
      process.env.ORDERS_DB_NAME = process.env[`${prefix}_DB_NAME`] || defaultDb;
      process.env.ORDERS_MONGO_URI = process.env[`${prefix}_MONGO_URI`] || '';
      process.env.ORDERS_MOUNT_PATH = mountPath;
      process.env.ORDERS_KIND = kind;
      const fake = new Module(path.join(ROOT, `__${id}_loader__.js`), module);
      fake.__brand = id;
      fake.filename = fake.id;
      fake.paths = Module._nodeModulePaths(ROOT);
      instance = loadOwn(b, path.join(ROOT, 'index.js'), fake);
      // The other files are normally loaded on first use. Load them now, while the copy's settings are in place.
      preload(b, SRC);
    } finally {
      for (const k of keys) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
    }
    return instance;
  }
  const enabled = () => process.env[`${prefix}_ORDERS`] !== '0';
  const shouldStart = () => (startsByDefault ? process.env[`${prefix}_SYNC`] !== '0' : process.env[`${prefix}_SYNC`] === '1');
  // Same shape as ./index.js, so server.js can mount it the same way.
  return {
    enabled,
    get publicRouter() { return load().publicRouter; },
    get router() { return load().router; },
    syncTeam: (hubUsers) => load().syncTeam(hubUsers),
    // The copy's own version of a file (for tests and diagnostics), e.g. inspect('src/config.js').
    inspect: (rel) => { load(); return loadOwn(b, path.join(ROOT, rel), module); },
    start() { if (shouldStart()) load().start(); },
  };
}

module.exports = { createBrand, OWN_SETTINGS };
