# Partial payment: the "-C" order flow

1. Team member taps Update status > Partial paid (amount + screenshot), as before.
2. The original order (#1300) leaves every queue at once (Cancelled tab, reason "Partial payment: replaced by #1300-C"), so no packing slip can be made for it. It stays in the Partial paid tab with "Create #1300-C in Shopify, total Rs <balance>" until the twin arrives.
3. Team cancels #1300 in Shopify and creates **#1300-C** with the total set to the balance. (The name must be exactly the original number + "-C".)
4. Shopify -> Shiprocket sync cancels #1300 and creates #1300-C there. Nothing to do in Shiprocket.
5. The next Shopify sync brings #1300-C here. It is confirmed automatically (by "System", via "partial_c") and appears in the Dispatch queue at the first step (Generate label / packing slip). Badge: "Partial -C - Rs X paid". The two orders are linked on both sides.

Notes
- A -C order has its own key: #1300-C = 10001300 (#1300-C2 = 20001300). Shiprocket / Shipway are still searched by the real name "1300-C". See `backend/orders/src/lib/orderKey.js`.
- The -C total is already the balance, so the app does not subtract the paid amount a second time.
- Reports: the replaced original is not counted as a cancellation or as a second order; no refund is flagged on it.
- Switch back to the old way (same order goes to Dispatch, paid amount written onto it in Shopify/Shiprocket): PUT /desk/config {"partialReplace": false}.
- First Shopify sync after deploying does one full reload (mapping version 3).

## Variant: make the "-C" order in Shiprocket (nothing to do in Shopify)

Setting **Partial payment > How is the "-C" balance order made?** (Desk settings, admin) or `PUT /desk/config {"partialVia": "shiprocket"}`. Default is `"shopify"` (steps above).

When the team taps Partial paid, the website itself:
1. creates **1300-C** in Shiprocket: a copy of #1300 (customer, address, items, pickup, size) as a COD order whose amount is the balance (the paid amount goes into `total_discount`; the result is checked against the balance BEFORE anything is sent);
2. only after that works, cancels **#1300** in Shiprocket;
3. adds #1300-C to its own orders (no Shopify id), so the normal "-C" rules apply: auto-confirmed, first Dispatch step (packing slip).

Safety
- Server switch `SHIPROCKET_PARTIAL_SYNC`: empty = off (the team does it the Shopify way), `dry` = works everything out and writes it to the order's history WITHOUT sending, `live` = sends. Needs the Shiprocket API user already used by the app.
- Create first, cancel second. If creating fails, #1300 is untouched. If cancelling fails, the team is told to cancel #1300 in Shiprocket by hand.
- Safe to repeat: an existing "1300-C" is never created twice.
- Only COD orders with no AWB yet. Anything else (not in Shiprocket yet, AWB already made, already cancelled, prepaid) is skipped with the reason shown, and the team falls back to the Shopify way.
- Nothing is changed in Shopify: the original stays open there (unfulfilled, full amount). Mark it by hand if your Shopify reports need that.
- Code: `replaceWithBalanceOrder` in `backend/orders/src/services/shiprocketClient.js`, `replaceInShiprocket` in `deskService.js`. Tests: `test/shiprocketReplace.test.js`, `test/partialC.test.js`.
- Local demo without a Shiprocket account: `SHIPROCKET_MOCK=1` and `SHIPROCKET_PARTIAL_SYNC=live`.
