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

## V2 (brief "Shopify Desk UI brief V2 for Fara", 20 Dec) - display only
Backend untouched. No endpoint, payload, queue rule or saved setting changed.
Done: team grid Split row fixed (a global `.split` style was turning the table row into a stacked grid; Split is now a grey line under Open orders), narrower grid columns, sticky Person+Present, Show everyone beside the heading, explanation in ⓘ, key line, Saved bar;
courier-cancelled warning back in Dispatch step 2 List view (red badge, counted in Problem); red rows in In-transit; List/Cards toggle readable; Cards view uses the ⋯ menu;
NDR in the compact card layout + desk tab (reads existing /desk/cases/counts); assignee pill; Update status 2-column tiles with phone + keys 1-6; order panel customer line, History filter/grouping/legend, live refresh, dispatch steps;
Settings: dispatch timing table, cancel reasons as chips, WhatsApp template + preview side by side, "Partial payments" heading, names search + collapsible groups, Copy webhook;
one chip style (no all-caps), "Due now" wording, grey totals, "Moved here", age chips, collapsed empty columns, On hold Call button, "—" for Unknown items, tidy names ending in ".", skeleton rows, Desk settings label.
### V2 finishing pass (20 Dec) - display only
Backend untouched. No endpoint, payload, queue rule or saved setting changed.
- Pay chips were still ALL-CAPS in List view (a more specific CSS rule beat the Cards fix): now "COD / Prepaid / Partial paid" everywhere; High RTO risk is red text on light red everywhere.
- A card a teammate moves stays 3 seconds with "#4782 moved to FU2 by Ishika", then fades (Confirm and Pending). Silent for your own actions, for filter changes and for bulk changes (more than 5 cards).
- Empty columns fold to a thin strip on On hold (FU2), Confirm (FU2/FU3) and NDR (FU2/FU3), as Pending, Partial-pay and Refund already did.
- Sidebar: open by default on screens 1440px or wider (a saved choice still wins). Collapsed icons show an instant tooltip with the page name and count.
- On hold count on the tab is always the server's whole-desk number (Dispatch filters used to overwrite it).
- In-transit: courier status shortened to the 8 fixed names (Delivered, In transit, Undelivered / NDR, RTO, Cancelled, Lost, Reverse, Other); the courier's own words stay in the hover. Cancelled / Cancellation requested keep their words and stay red. "Days" counts calendar days in India time, so an order handed over yesterday evening is 1, not 0.
- NDR: when every card carries the same courier line, it is said once in the bar, not on every card.
- Order panel: refreshes every 10 s and shows "Updated just now: ..." when History gets a new line; customer name tidied; assignee is a named pill; courier status uses the short names.
- Partial-pay card menu order is now WhatsApp · Confirmed · Partial paid · Refund · Cancel (red, last), the same order rule as every other queue.
- ⓘ buttons have hover text.
Still open: the "When" column width on Closed & shipped > Partial paid is fixed at 120px in CSS but should be checked against real rows in a browser.
