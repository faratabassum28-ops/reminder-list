# Shopify Desk UI redesign (display only)

Brief: "Shopify Desk UI brief for Fara", sections A to F, plus the colour/type rules of section 11 on the desk screens.
No endpoint, payload, queue rule or saved setting was changed. Backend untouched.

## Test after each step: every button does what it did before
Same inputs, same saved data. Check on Confirm, Pending, Cancel, Partial-pay, Refund, Dispatch (steps 1-4), On hold, Closed & shipped, Settings:
1. Update status: Confirmed / Did not pick up / Partial paid / Cancel save the same result as before (also from the order panel).
2. Refund (now in the ... menu) opens the same sheet and sends the order to the Refund queue.
3. Assign: the initials open the same dropdown; bulk bar: Assign / Unassign / Clear call /desk/assign/bulk as before.
4. Settings: change one value on each tab, save, reload, value is kept. Team assignment saves via its own bar.
5. Call links still dial; WhatsApp links still open.

## Files
New: src/orders/desk-redesign.css, pages/desk/deskKit.jsx (menu, avatars, helpers), pages/desk/deskBars.jsx (queue bar, floating bulk bar)
Changed: OrdersApp.jsx (workspace dropdown, icon rail, tab title), ShopifyDesk.jsx, DeskQueue.jsx, CancelQueue.jsx, PartialPayQueue.jsx,
RefundQueue.jsx, HoldOrders.jsx, DeskLists.jsx, DispatchBoard.jsx, shared.jsx (card, order panel, bulk bar, pay tag, due chip),
DeskSettings.jsx, AssignSettings.jsx

## Known gaps / notes
- Not checked in a browser (none available where this was built). Build passes; the new card was render-tested with sample data.
- Duplicate "Nitin Sachdeva": the team list has no email, so the end of the login id is shown. Real email needs `email` added in deskService.team().
- Cancelled "Unknown" under Items: not fixed. Rows show Shopify itemsSummary; needs a look at real rows.
- Dispatch steps 3 and 4 keep their date filter inside each service block; only step 2 was moved onto the service row.
