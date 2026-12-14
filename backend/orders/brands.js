// A second, completely separate copy of Order Analytics for the "Atwaa Orders" brand.
//
// "MySoulOrders" is the normal instance (./index.js). Atwaa gets the SAME code but its own world:
//   - its own database          ATWAA_DB_NAME (default "atwaa_orders"), or ATWAA_MONGO_URI for a separate cluster
//   - its own (empty) settings  nothing is copied from MySoulOrders; the Settings page starts fresh
//   - its own integrations      blank until you fill the ATWAA_* variables (ATWAA_SHEET_ID, ATWAA_SHOPIFY_SHOP,
//                               ATWAA_SHOPIFY_CLIENT_ID, ATWAA_SHOPIFY_CLIENT_SECRET, ATWAA_SHIPWAY_USERNAME,
//                               ATWAA_SHIPWAY_LICENSE_KEY, ATWAA_SHIPROCKET_EMAIL, ATWAA_SHIPROCKET_PASSWORD, ATWAA_CRON_SECRET ...)
//   - its own background jobs   OFF until ATWAA_SYNC=1 (nothing to sync yet)
// The loading itself (private module cache per copy) lives in ./brandLoader.js; the Wholesale copy is ./wholesale.js.
const { createBrand } = require('./brandLoader');

module.exports = createBrand({ id: 'atwaa', prefix: 'ATWAA', mountPath: '/api/orders-atwaa', defaultDb: 'atwaa_orders' });
