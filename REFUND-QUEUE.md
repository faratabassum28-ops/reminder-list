# Refund queue

Prepaid and partial-paid orders get a **↩ Refund** button (Confirm / Pending / Cancel queue / Partial-pay queue / Dispatch cards, and the Partial paid list).

1. Button -> note is required -> order leaves its queue (nothing gets packed) and lands in the **Refund queue** tab, Step 1.
2. **Step 1 · Process refund**: a person refunds the money in Shopify / Razorpay, then enters amount (+ reference) here. The app then cancels the order in Shiprocket, Shipway and Shopify, and sets the Shopify tag `team-refund` (it replaces team-confirmed / team-cancelled). If any system fails, the card shows "Cancel by hand: ..." and the history has the reason.
3. **Step 2 · Inform the customer**: pick WhatsApp / Call / Email, save. The order closes as Cancelled, reason "Refunded".

Rules
- The app never moves money. Step 1 is the person saying "I refunded it".
- Button is hidden once the parcel is handed to the courier (use RTO then). Not shown for COD orders with nothing paid.
- A refunded order cannot be restored and is skipped by the re-cancel sweep.
- "-C" twin: refunds the advance paid on the original (paidEarlier).
- Code: `lib/desk.js` (to_refundq, refund_process, refund_inform), `services/deskService.js` (propagateRefund), `frontend/.../RefundQueue.jsx`, `RefundButton` in `shared.jsx`. Tests: `test/refundq.test.js`.
