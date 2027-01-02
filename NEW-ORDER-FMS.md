# New Order FMS (11th app)

Replaces the workflow tabs of the "New Order FMS" Google Sheet. The sheet keeps receiving bookings; the calls and checks happen on the website (`/new-order`).

## Code
- `backend/neworder/pipelines.js` — the 8 workflows, their steps, checklists and timings (edit here)
- `backend/neworder/rules.js` — due-date maths (India time, Sundays + holidays off)
- `backend/neworder/engine.js` — what logging a step does
- `backend/neworder/routes.js`, `sync.js`, `models.js` — API, booking import, data (`nofms_records`, `nofms_config`)
- `frontend/src/neworder/` — screens

## Go-live
1. `cd backend && npm run test:neworder`
2. Deploy backend and frontend as usual. No new environment variables.
3. Admin Settings > People & access: give New Order FMS to the team.
4. In the sheet: Extensions > Apps Script > add a file, paste `backend/neworder/sheet/ExportHistory.gs`, run `exportNewOrderHistory`, open the logged link and download the file.
5. `cd backend` (with `.env` pointing at the live database):
   - `npm run import:neworder -- /path/new-order-history.json` (dry run, shows counts)
   - add `--close-before=YYYY-MM-DD` if very old untouched rows should not show as overdue
   - add `--apply` to write
6. New Order FMS > Settings: paste the booking web app link and secret key (same as Lead FMS), set who does each step, Save, then "Check now".
7. Stop editing the workflow tabs. Delete the exported file (it has student details).

## What the import keeps
- One record per workflow row, with every step that has a date or status (a blank step no longer hides later ones). The latest step with a status decides the current step.
- The call response tabs (caller, status, note) are added to each person's history.
- A raw copy of every non-empty row of every tab (`nofms_sheet_rows`), shown under "Google Sheet records" on a person.
- Cell comments, formulas and formatting are not exported, so keep the Google Sheet read-only.
- Check afterwards with `node neworder/check-history.mjs /path/new-order-history.json`.

## Where it differs from the sheet (please confirm with the team)
- Follow-up timing is counted from when the call is logged (onboarding, referral, accountability). The sheet mixed planned and actual times.
- Holidays apply to every step. In the sheet, some columns pointed at empty holiday ranges, and referral tabs ignored holidays.
- Due payment: every payment check is the same day 6 PM; every repeat call is the next working day 12 PM.
- Old payment / batch shifting: repeat calls are the next Thursday 2 PM, checks the next working day.
- "Fill the Old Payment / Batch Shifting form" steps are now one button that creates the record.
- Marking a payment "Paid" creates a Payment Verification record (replaces the balance payment form).
- Accountability Calls start for every new booking (switch in Settings).

## Not included
- Payment Status lookup from the Students Records sheet, and payment screenshots on new bookings.
- Automatic import of super-referral bookings and "All Due Payments" rows: add these with "+ Add student" for now.
- Slack / email reminders.
