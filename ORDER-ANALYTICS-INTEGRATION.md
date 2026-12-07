# Order Analytics — now the 4th app INSIDE this project

One repo, one backend, one deploy, one login. Nothing else to run.

| Where | What |
|---|---|
| `frontend/src/orders/` | the Order Analytics screens (opened at `/orders`, same layout as the other apps) |
| `backend/orders/` | the Order Analytics server code (sheet / Shopify / Shipway sync, Shopify desk, NDR, RTO...), mounted at `/api/orders/*` |
| `backend/orders/test/` | its tests: `cd backend && npm run test:orders` |

- **Login:** the hub login only. Roles are set on the hub's **Users** page: tick **Order Analytics**, then the desk team(s) (Confirmation / Dispatch). Admins see everything.
- **Data:** its own database (`ORDERS_DB_NAME`, default `mysoul_orders`) so it never mixes with the Reminder List. To KEEP your old Order Analytics data, set `ORDERS_MONGO_URI` to the old server's `MONGO_URI`.
- **People already in Order Analytics:** a hub user whose e-mail starts with an existing username (or has the same full name) is linked to that login, so their history stays under their name.

## Move over (once)
1. `cd backend && npm install` (new packages: multer, exceljs, csv-parse, google-auth-library), commit the updated `package-lock.json`; `cd ../frontend && npm install` (recharts).
2. Copy the settings of the OLD Order Analytics server (Render > Environment) into the hub backend's environment — the names are the same (`SHEET_*`, `SHOPIFY_*`, `SHIPWAY_*`, `CRON_SECRET`, `SYNC_INTERVAL_MIN`...). See `backend/.env.example`. `MONGO_URI` is NOT copied: use `ORDERS_MONGO_URI` instead (or leave blank). `STAFF_TOKEN_SECRET` is no longer needed.
3. Four addresses changed (now on the hub backend, under `/api/orders`). Update where they are used:
   - Shopify app redirect URL: `https://<hub-backend>/api/orders/shopify/callback`, then Settings > Connect Shopify again if asked
   - Shopify webhooks (if used): `https://<hub-backend>/api/orders/webhook/shopify`
   - Google Sheet Apps Script (`backend/orders/apps-script/`): `SERVER_URL` = hub backend, path `/api/orders/webhook/sheet`
   - cron-job.org: `https://<hub-backend>/api/orders/cron/sync?key=<CRON_SECRET>`
4. Push. After it works, the old Order Analytics repo/service can be switched off.

Extra env: `ORDERS_SYNC=0` stops the background jobs on an instance (leave at 1 on exactly one instance).

## Shiprocket (second shipping service, next to Shipway)

Orders can now ship through **Shipway or Shiprocket**. The packing team chooses per order, and everything after that follows the choice.

**How it works on the Dispatch board**
1. **Packing slip → DONE** opens a chooser: *Shipway* or *Shiprocket*. It cannot be skipped (the server refuses a slip with no choice).
2. From then on every card (Order packed, Order handover, On hold) shows a coloured **Shipway (blue) / Shiprocket (purple)** tag and a tinted card.
3. **Order packed**: the AWB and courier are read from the order's own service.
4. **Order handover** is split in two parts: a **Shipway** half and a **Shiprocket** half. Each has its own *Create manifest* button, its own manifest groups, its own loose orders and its own courier list. Shipway and Shiprocket orders can never be handed over together.
5. **In-transit orders** show a *Service* column and a Both / Shipway / Shiprocket filter. Tracking is fetched from the service the order was booked with, and is stored in the same collection, so NDR, RTO, weight cases, funnel and the Overview work for Shiprocket orders with no extra setup.
6. Orders that were already past the slip step before this change count as **Shipway**.

**Connect Shiprocket (once)**
1. Shiprocket → Settings → API → **Add New API User** (use a different email from your main login).
2. On the server set `SHIPROCKET_EMAIL` and `SHIPROCKET_PASSWORD` (that API user's) and redeploy. See `backend/.env.example`.
3. Order Analytics → Settings → **Shiprocket** card → *Test connection*.
4. The order number in Shiprocket must equal the Shopify order number (`2919` or `#2919` both match).

`SHIPROCKET_MOCK=1` pretends to be Shiprocket for local testing (no account needed).

**Things to check against your own Shiprocket account** (their docs are a client-rendered page, so these were written from the public API and are covered by tests with a fake Shiprocket, not a live account):
- *Order lookup* uses `GET /v1/external/orders?search=<order no.>` and accepts only the exact `channel_order_id`.
- *Tracking* uses `GET /v1/external/courier/track/awb/{awb}`; numeric statuses and text are mapped onto the same codes Shipway uses (`lib/shiprocketMap.js`).
- *Manifest* uses `POST /v1/external/manifests/generate`. Shiprocket sends back a PDF link and **no manifest id**, so the app makes its own reference (`SR-<digits from the link>`) to group the orders and keeps the link on the group ("Open manifest PDF"). If Shiprocket needs a pickup to be scheduled first, the manifest call is refused and the reason is shown on each card.
- *Manifests made in the Shiprocket panel are read back.* Orders at Order packed / Order handover that are Shiprocket and not on a manifest are looked up in Shiprocket (the order's own manifest id, else `POST /v1/external/manifests/print` for that one order, which only answers for an already-manifested order). Orders with the same manifest are grouped on **Order handover**, and **one photo of the manifest hands over every order in the group**. It runs in the background when the board loads (each unmanifested order is re-asked at most every 10 minutes) and on the **Fetch Shiprocket manifests** button. Shiprocket sends no manifest id on the print call, so the reference is `SR-<digits of the PDF link>`. *Check on a live account that the print call answers for a manifested order; if your account puts the id on the order itself, that is used first.*
- Weights are read as **kg** (`SHIPROCKET_WEIGHT_UNIT=g` to change).

Tests: `cd backend && npm run test:orders` (new: `shiprocket.test.js`, `shiprocketSync.test.js`).

### Order packed: "Check shipping status"

One button above the Order packed cards asks Shipway / Shiprocket about **every** card at once and saves the answer on each card. It also refreshes by itself every 10 minutes for cards not checked in the last 30 minutes. Each card then says one of:

| Card says | Meaning | What to do |
|---|---|---|
| ✓ **AWB ready** | The service has made the AWB | Press DONE |
| **Waiting for the shipment** | The order is there but no shipment exists (Shiprocket status NEW) | Create it in the service (weight, size, courier), then DONE |
| **Cancelled in …** | Cancelled at the service, it will never get an AWB | *Cancel here too*, or reopen it there |
| **Not in …** | The service does not have the order | *⇄ Use the other service* |

The chips above the cards (All, AWB ready, Waiting, Cancelled, Not found, Not checked) filter the column. Nothing is created or cancelled automatically: the check only reads.

## Two workspaces: MySoulOrders and Atwaa Orders

Opening **Order Analytics** now shows two tabs across the top.

| Tab | What it is |
|---|---|
| **MySoulOrders** | Everything that existed before (same data, same settings, same URLs `/api/orders/*`). |
| **Atwaa Orders** | The same screens and the same code, but on its **own empty database** and its **own fresh settings** (`/api/orders-atwaa/*`). Nothing is copied from MySoulOrders. |

- The tab you pick is remembered in the browser. Date ranges and filters are remembered per tab.
- Same people, same permissions: whoever has Order Analytics on the Users page sees both tabs, with the same desk roles.
- Atwaa starts with no sheet, Shopify, Shipway or Shiprocket connected and its background jobs **off**. To build it out, set the `ATWAA_*` variables (see `backend/.env.example`), then `ATWAA_SYNC=1`. Shopify's redirect / webhook addresses for Atwaa use `/api/orders-atwaa/...` instead of `/api/orders/...`.
- Because it is one codebase loaded twice (`backend/orders/brands.js`), every future fix to Order Analytics applies to both tabs.

## Dispatch queue: updated flow

1. **Packing slip**: pressing DONE and choosing Shipway / Shiprocket fetches the AWB from that service first. No AWB = nothing is saved and the order **stays at Packing slip** (the screen says why and offers "Fetch again"). If the service cannot give an AWB, the person can **type the AWB and courier** here instead; the order then moves on like any other. Any order found at Create manifest, Pack Orders or Handover Orders without an AWB is brought back to Packing slip automatically (orders on hold are left until resumed).
2. **Create manifest**: every order must be part of a manifest. Shiprocket: press **Check manifests** (also runs in the background every 10 minutes): found = the order moves to Pack Orders with the manifest saved. Shipway: **Create Shipway manifest** as before. An order that is not part of a manifest (or that Shipway refuses) stays here with the query **Manifest Missing** on its card; the query closes by itself once the order is on a manifest.
3. **Pack Orders** (was "Order packed"): the orders are grouped by manifest for both services. DONE on a manifest moves every order on it to Handover Orders. A photo is only needed if "photo of the box" is switched on in Settings.
4. **Handover Orders** (was "Order handover"): select a manifest and upload **one image**; it hands over every order on that manifest.

Note: if an admin already renamed these steps in Settings, the saved names win over the new defaults.

## Partial payments -> Shopify (paid amount + balance)

When the confirmation team saves a **Partial paid** order (Shopify Desk, or the Confirm Queue), the order is also updated **in Shopify**:

- a manual payment for the paid amount is recorded, so Shopify shows **Partially paid**, "Paid ₹X" and the **outstanding balance**;
- the order note gets a line: `Partial payment (Reminder Hub): Rs X paid, Rs Y to collect on delivery.`;
- the order keeps the `team-partial-pay` tag.

It is safe to repeat (only the missing amount is ever recorded), never slows the team down, and failures are written to the order's history and retried on every refresh.

**Switch on (once):** `SHOPIFY_SCOPES=read_orders,read_customers,write_orders`, redeploy, then Settings → *Connect Shopify* again to approve the new scope.

**Send all existing partial orders to Shopify:** as an admin call `POST /api/orders/api/desk/partials/sync-shopify` (`/api/orders-atwaa/...` for Atwaa). It returns `{ tried, done, failed, errors }`; run it again until `failed` is 0. One order: `POST /api/orders/api/desk/orders/:orderId/partial/sync-shopify`.

Tests: `node --test orders/test/shopifyPartial.test.js`. Check once on your live store that `orderCreateManualPayment` is accepted for your COD orders.

## Inventory (new page, sidebar: Inventory)

Product-wise stock, read from data the app already has (Shipway/Shiprocket tracking, Shopify items, the dispatch desk). **Only orders that have an AWB count as having left**; orders without one show as "No AWB yet".

Per product, from an **opening stock** (default 100; admins change the default, or one product's number, right on the page):

| Column | Meaning |
|---|---|
| On the way | AWB made, picked up / in transit / NDR |
| Delivered | reached the customer |
| RTO coming back | travelling back, or at our door and not yet checked in |
| Back fine / Damaged / Wrong | the three results when an RTO parcel is checked in |
| Lost | courier lost it |
| Available | opening - everything that left. Parcels back **fine** are not subtracted |

- **Check in an RTO parcel** (Inventory > Orders behind the numbers, or RTO & Returns): pick *Received - fine*, *Product damaged* or *Wrong product*. It also ticks the parcel as received on the RTO page. Damaged / wrong stay out of "Available".
- **AWB check** box at the top: type an AWB or order number to see whether it exists, what is inside and where it stands.
- Period filter is by order date. "By variant" splits a product by size / language etc.
- Open to Admin, Confirmation and Dispatch teams; only admins change opening stock. Works in both MySoulOrders and Atwaa Orders.
- Code: `backend/orders/src/lib/inventory.js` (rules), `services/inventoryService.js`, routes `/desk/inventory*`, tests `test/inventory.test.js`, page `frontend/src/orders/pages/Inventory.jsx`.
