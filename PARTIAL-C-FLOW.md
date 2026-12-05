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
