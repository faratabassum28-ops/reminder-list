require('dotenv').config();
const env = process.env;
module.exports = {
  // Which kind of workspace this copy is: "standard" (MySoulOrders, Atwaa Orders) or "wholesale" (orders come from the Wholesale sheet, see ../wholesale.js).
  kind: (env.ORDERS_KIND || 'standard').toLowerCase() === 'wholesale' ? 'wholesale' : 'standard',
  // Where this copy of Order Analytics is mounted on the server (Atwaa Orders runs as a second copy under /api/orders-atwaa, see ../brands.js).
  mountPath: (env.ORDERS_MOUNT_PATH || '/api/orders').replace(/\/+$/, ''),
  sheet: {
    id: env.SHEET_ID || '',
    orderTab: env.SHEET_ORDER_TAB || 'Order Sheet',
    masterTab: env.SHEET_MASTER_TAB || 'OrdersMaster',
    source: (env.SHEET_SOURCE || 'csv').toLowerCase(),
    orderGid: env.SHEET_ORDER_GID || '',
    masterGid: env.SHEET_MASTER_GID || '',
    saFile: env.GOOGLE_SERVICE_ACCOUNT_FILE || '',
    saJson: env.GOOGLE_SERVICE_ACCOUNT_JSON || '',
  },
  // Auto-sync is ON by default (every 15 min). Set SYNC_INTERVAL_MIN=0 to turn it off.
  syncIntervalMin: env.SYNC_INTERVAL_MIN === undefined || env.SYNC_INTERVAL_MIN === '' ? 15 : Math.max(0, Number(env.SYNC_INTERVAL_MIN) || 0),
  // Shopify Admin API (Dev Dashboard app, client-credentials grant). Secrets live in the host's environment only.
  shopify: {
    // Store subdomain only: for https://my-store.myshopify.com use "my-store". Pasting the full address also works.
    shop: (env.SHOPIFY_SHOP || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\.myshopify\.com.*$/, '').replace(/\/.*$/, ''),
    clientId: (env.SHOPIFY_CLIENT_ID || '').trim(),
    clientSecret: (env.SHOPIFY_CLIENT_SECRET || '').trim(),
    apiVersion: (env.SHOPIFY_API_VERSION || '2026-04').trim(),
    // Permissions asked for when linking the store (install link flow). Add read_all_orders once Shopify has approved it.
    // When the team (or the system) cancels an order here, cancel it in Shopify too. Needs write_orders. SHOPIFY_CANCEL_ON_CANCEL=0 turns it off.
    cancelOnCancel: env.SHOPIFY_CANCEL_ON_CANCEL !== '0',
    scopes: (env.SHOPIFY_SCOPES || 'read_orders,read_customers').replace(/\s+/g, ''),
    // Shopify hands out expiring tokens (renewed automatically). Set to 0 only if Shopify rejects them for your app.
    expiringTokens: env.SHOPIFY_EXPIRING_TOKENS !== '0',
    // How often to pull new and changed orders (0 = only after sheet changes and by button).
    syncIntervalMin: env.SHOPIFY_SYNC_INTERVAL_MIN === undefined || env.SHOPIFY_SYNC_INTERVAL_MIN === '' ? 2 : Math.max(0, Number(env.SHOPIFY_SYNC_INTERVAL_MIN) || 0),
  },
  // Shipway (dispatch and tracking). The licence key is under Shipway > Profile > Manage profile; it is NOT the login password.
  shipway: {
    username: (env.SHIPWAY_USERNAME || '').trim(), // the Shipway login email
    licenseKey: (env.SHIPWAY_LICENSE_KEY || '').trim(),
    apiBase: (env.SHIPWAY_API_BASE || 'https://app.shipway.com').trim().replace(/\/+$/, ''),
    // How the order number was pushed to Shipway: "1874", "#1874", or auto (try both, remember the one that works).
    orderIdFormat: ['number', 'hash', 'auto'].includes((env.SHIPWAY_ORDER_ID_FORMAT || '').toLowerCase()) ? env.SHIPWAY_ORDER_ID_FORMAT.toLowerCase() : 'auto',
    // Path (after /api/) of Shipway's create-manifest call. Match it to the Shipway docs for your account.
    manifestPath: (env.SHIPWAY_MANIFEST_PATH || 'Createmanifest').trim().replace(/^\/+|\/+$/g, ''),
    // Path (after /api/) of Shipway's cancel-order call, used when the team cancels an order here. Match it to the Shipway docs for your account.
    cancelPath: (env.SHIPWAY_CANCEL_PATH || 'Cancelorders').trim().replace(/^\/+|\/+$/g, ''),
    // 0 switches off cancelling in Shipway when the team cancels an order here (default: on).
    cancelOnTeamCancel: env.SHIPWAY_CANCEL_ON_TEAM_CANCEL !== '0',
    // How often to refresh tracking status (0 = only by button).
    syncIntervalMin: env.SHIPWAY_SYNC_INTERVAL_MIN === undefined || env.SHIPWAY_SYNC_INTERVAL_MIN === '' ? 10 : Math.max(0, Number(env.SHIPWAY_SYNC_INTERVAL_MIN) || 0),
  },
  // Shiprocket (second dispatch and tracking provider, next to Shipway). Create an API user in Shiprocket > Settings > API > Add New API User
  // and use THAT email and password here (it must be different from the main Shiprocket login).
  shiprocket: {
    email: (env.SHIPROCKET_EMAIL || '').trim(),
    password: (env.SHIPROCKET_PASSWORD || '').trim(),
    apiBase: (env.SHIPROCKET_API_BASE || 'https://apiv2.shiprocket.in').trim().replace(/\/+$/, ''),
    // When the packing team marks a slip done and Shiprocket has the order but no AWB yet, ask Shiprocket to assign a courier (this books the shipment and
    // uses wallet balance). Set SHIPROCKET_AUTO_ASSIGN=0 to turn it off. SHIPROCKET_COURIER_ID forces one courier; empty = Shiprocket picks by your rules.
    autoAssign: env.SHIPROCKET_AUTO_ASSIGN !== '0',
    courierId: (env.SHIPROCKET_COURIER_ID || '').trim(),
    // How often to refresh tracking status (0 = only by button). Shipway and Shiprocket orders share one timer.
    syncIntervalMin: env.SHIPROCKET_SYNC_INTERVAL_MIN === undefined || env.SHIPROCKET_SYNC_INTERVAL_MIN === '' ? 10 : Math.max(0, Number(env.SHIPROCKET_SYNC_INTERVAL_MIN) || 0),
    // When the desk auto-cancels an order (no answer after 6 follow-ups), cancel it in Shiprocket too. Set SHIPROCKET_CANCEL_ON_AUTO_CANCEL=0 to turn it off.
    cancelOnAutoCancel: env.SHIPROCKET_CANCEL_ON_AUTO_CANCEL !== '0',
  },
  // Meta Conversions API: delivered orders are sent to Meta so ads can be optimised on them. OFF until META_CAPI_ENABLED=1.
  meta: {
    enabled: env.META_CAPI_ENABLED === '1',
    pixelId: (env.META_PIXEL_ID || '').trim(), // Events Manager > your dataset (pixel) ID
    accessToken: (env.META_CAPI_ACCESS_TOKEN || '').trim(),
    eventName: (env.META_CAPI_EVENT_NAME || 'OrderDelivered').trim(), // not "Purchase": the website pixel already uses that at checkout
    testCode: (env.META_CAPI_TEST_CODE || '').trim(), // used by the Test button only, never by the automatic run
    apiVersion: (env.META_API_VERSION || 'v26.0').trim(),
    syncIntervalMin: Math.max(5, Number(env.META_CAPI_INTERVAL_MIN) || 30),
  },
  // Confirm Queue / Dispatch Desk. Proof video is built into the data model but off until switched on (FLOW_VIDEO_ENABLED=1).
  flow: { videoEnabled: env.FLOW_VIDEO_ENABLED === '1' },
  // Public address of the hub's backend, which now serves Order Analytics too (used for the Shopify redirect URL). Render sets RENDER_EXTERNAL_URL by itself.
  publicUrl: (env.PUBLIC_URL || env.RENDER_EXTERNAL_URL || '').trim(),
  // Where the people-facing site lives (first FRONTEND_URL entry): the "Back to the dashboard" link after Shopify connects.
  dashboardUrl: ((env.FRONTEND_URL || '').split(',')[0] || '').trim().replace(/\/+$/, ''),
  // Secret for the external trigger URL /api/orders/cron/sync (cron-job.org, UptimeRobot, GitHub Actions).
  cronSecret: env.CRON_SECRET || '',
  cronMinAgeMin: Number(env.CRON_MIN_AGE_MIN) || 5,
};
