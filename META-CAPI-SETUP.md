# Meta Conversions API: delivered orders

Every order that Shipway or Shiprocket marks **Delivered** is sent to Meta as the event `OrderDelivered`, with the order value and hashed customer details. Each order is sent once. It is **off** until you switch it on.

## What is sent
| Field | Content |
|---|---|
| Customer (SHA-256 hashed) | phone, email, first and last name, city, state, PIN, country, an id made from the phone |
| Click ids (not hashed, Meta requires this) | `fbc` / `fbp`, only when the Shopify order has them |
| Order | value, currency, order number, delivery time |

Not sent: street address, product names, IP address. Wholesale orders are never sent.

## Set up
1. Meta **Events Manager** > choose the dataset (pixel) your website already uses > copy its ID.
2. Same dataset > **Settings** > Conversions API > **Generate access token**.
3. Render > backend > Environment: `META_PIXEL_ID`, `META_CAPI_ACCESS_TOKEN`. Keep `META_CAPI_ENABLED=0`. Never commit the token.
4. Deploy (backend and frontend). The first Shopify sync reloads all orders once, to pick up ad click ids.
5. Events Manager > **Test events** > copy the code. Order Analytics > Settings > **Meta Conversions API** > paste it > **Send test events**. Meta still processes test events, so they are real data.
6. When they look right, set `META_CAPI_ENABLED=1` and redeploy. A minute after start it sends everything delivered in the last 7 days, then every 30 minutes.
7. Events Manager > **Custom conversions** > create one from `OrderDelivered`, so ad sets can optimise for it.

## Before you move ad budget to it
- **7-day attribution.** Meta's longest click window for optimisation is 7 days. A parcel delivered 9 days after the ad click will not be credited to that ad. Check how long your deliveries take.
- **Volume.** An ad set needs roughly 50 of its optimisation event a week to learn well. Try it on one ad set next to your current Purchase ad set and compare.
- **Old orders.** Meta refuses events older than 7 days. For past delivered customers, upload a customer list as a Custom Audience instead.
- **Privacy.** Make sure your privacy policy says customer details are shared with advertising partners.

## Optional settings
`META_CAPI_EVENT_NAME`, `META_CAPI_INTERVAL_MIN`, `META_API_VERSION` (default v26.0), `META_CAPI_TEST_CODE`. For Atwaa use the `ATWAA_` prefix on each name.

## Code
`backend/orders/src/lib/metaCapi.js` (what is sent), `services/metaCapiSync.js` (sending), tests `backend/orders/test/metaCapi*.test.js`.
