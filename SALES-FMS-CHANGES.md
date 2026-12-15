# Sales FMS — changes in this update

## 1. "Overdue" even though the call was made on time — fixed
Cause: a lead arriving at 06:03 got FU1 planned for 06:03, but working hours start at 10:00, so a call made at 09:53 was shown as "3h 49m late".
Also Settings had working hours 10:00 -> 07:00 (7 AM, not 7 PM), which is invalid.
- A call is now **due when it falls inside working hours** (06:03 -> 10:00 AM). Overdue only after due time + 30 min grace. Call-later times stay exact.
- Applied everywhere: Leads table (new "Due" column), Today / Delayed lists, badges, Board, Team scorecard, Activity delay (`dueAt` in leadService.js / leadUtils.js).
- Settings: **AM/PM time pickers**, live sentence ("Calls are due between 10:00 AM and 7:00 PM"), and saving is refused if the end is not after the start. A broken saved window is ignored (10 AM–7 PM used) until fixed.

## 2. Call Planner (kanban) — new, for everyone
Overdue · Today · Tomorrow · Rest of this week · Next week · Later. "Next call in 12 min" banner, 7-day load strip, search / caller / workshop filters, "Then FU3 …" line.
Heads-up toast 10 minutes before calls fall due.

## 3. Red / yellow / green
Red = overdue (or called late) · Yellow = due today · Green = on track / called on time. On Leads table, Today / Delayed cards and the Planner, with a legend.

## 4. Team Hub — Assignments + Team Performance + Reports combined (admin)
One filter bar: Period · Daily / Weekly comparison (Tue->Mon) · Person · Measure.
KPIs vs previous period, comparison chart + person-by-day/week heat table, scoreboard, assignment pipeline, call outcomes, monthly table, "How to read this page". Old URLs redirect here.

## 5. Closer Performance
Click any closer (or "Not matched") -> every enrollment (date, S No, student, programme, "Closed By" as in sheet, fee, received, due) and every lead assigned, CSV download, and a checklist of what the revenue import leaves out (duplicates, blocklist, tests).
Settings -> **Closer names**: map sheet spellings ("Faraz = Fara") so revenue lands on the right person.

## Tests
`npm run test:salesfms` (new: dueTime, teamHub, closer drill-down).
Not changed: Lead FMS (`leadfms`) — same fixes can be copied over if you want them there too.
