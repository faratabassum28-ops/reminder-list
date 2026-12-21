# Attendance (10th app)

Same login, server and deploy as the other apps. Code: `backend/attendance/`, `frontend/src/attendance/`. API: `/api/attendance/*` (needs the `attendance` app on the user).

## Set up
1. Users page: tick **Attendance** for each person. Admins always have it.
2. Choose roles: **Coordinator** and/or **Leader** (one person can hold both). Hub admin = Attendance Admin.
3. Attendance > **Team Members** > Add person (or **Paste from sheet**). Everyone who raises leave needs a profile linked to their login.
4. Starter departments and Work Timelines are seeded automatically on first start.
5. Run `npm run test:attendance` in `backend/` (31 rules tests).

## Rules in short
- Stored day codes: F, H, SL, EH, LC, LE, AU, WW. Derived (never stored): NA, WO, CH, HH.
- Salary: S = J+K+L+M+0.5*(H+MAX(0,I-R)); U = MAX(0,S-T-P); V = F-U-Q; Y = ROUND(W/F*V, 2). Allowance (2 free short leaves, 1 free) is Full-time on eligible timelines only. Comp days = WW count.
- EH 1/month, SL 2/month (max 2 hours, setting), single day, full-time only. LC/LE can be ranges (max 31 days) or a half day.
- Planned leave (EH, LC) from today onward. SL and LE can go back to the start of this month. No overlaps, locked months refused.
- Approver = the person's approver (default first Coordinator). Coordinator sees all requests, Leader only their own people, Admin when there is no approver.
- Grid edits: Coordinator/Admin, up to today, current or previous unlocked month. Leave-linked cells: cancel the request instead.
- Month close (Admin): lock/unlock, export `Salary_<Mon>_<Year>.xlsx` (formulas, yellow unlocked W column, plus an Attendance Grid sheet).

## Acceptance checklist (run on your real database)
- [ ] Add a Full-time person, mark Present for the month, export: salary = W.
- [ ] Raise 3 Short Leaves: 3rd is refused. Raise 2nd Early Out: refused.
- [ ] Intern raises LC: counts as deductible in the export.
- [ ] Approve and reject a leave as Coordinator and as Leader; check notices.
- [ ] Lock a month: leave and grid edits are refused. Unlock: works again.
- [ ] Mid-month joiner: salary pro-rated by days from joining.
- [ ] Paste 3 rows from the sheet: preview, then add.

Not run in the build sandbox: the API against a real MongoDB (no MongoDB available) and browser checks of the screens. Rules and the Excel formulas are tested.
