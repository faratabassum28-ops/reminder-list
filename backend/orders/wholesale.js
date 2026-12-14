// The "Wholesale" workspace: a third copy of Order Analytics (same code, own database) whose orders are NOT from Shopify but from the
// Wholesale Google Sheet. It is deliberately small:
//   - sidebar: Overview, Shopify desk (the Dispatch queue only: the same 4 steps), Customers (the names stored from the sheet), Settings
//   - the sheet is read every WHOLESALE_SYNC_INTERVAL_MIN minutes (default 10) and by the "Refresh from sheet" button; nothing is written back
//   - every open, complete row joins the Dispatch queue at "Generate label"; the packing team then works it exactly like a Shopify order
//
// Environment (all optional; the defaults point at the shared Wholesale sheet):
//   WHOLESALE_ORDERS=0         hide / disable the Wholesale tab on the server
//   WHOLESALE_SYNC=0           do not start the background jobs
//   WHOLESALE_DB_NAME          database (default "wholesale_orders"), or WHOLESALE_MONGO_URI for a separate cluster
//   WHOLESALE_SHEET_ID         the sheet (default: the Wholesale orders sheet), WHOLESALE_SHEET_ORDER_GID (default 0)
//   WHOLESALE_SHIPWAY_* / WHOLESALE_SHIPROCKET_*   its own shipping accounts, if different from MySoulOrders
const { createBrand } = require('./brandLoader');

const SHEET_ID = '1-86-XsdWiGAEb5sdzqlI97eX2T8V3BrA2ZtpAYfC4zE';

module.exports = createBrand({
  id: 'wholesale', prefix: 'WHOLESALE', mountPath: '/api/orders-wholesale', defaultDb: 'wholesale_orders', kind: 'wholesale', startsByDefault: true,
  defaults: { SHEET_ID, SHEET_ORDER_GID: '0', SHEET_ORDER_TAB: 'Sheet1', SHEET_SOURCE: 'csv', SYNC_INTERVAL_MIN: '10' },
});
