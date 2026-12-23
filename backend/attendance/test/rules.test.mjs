// Run: npm run test:attendance
// Checks the pure rules against the examples and the Acceptance checklist of the "MySoul Attendance App — Build Spec".
import test from "node:test";
import assert from "node:assert/strict";
import * as R from "../rules.js";

const NOV = "2026-11"; // 30 days, starts on a Sunday
const STANDARD = { _id: "t1", name: "Standard Day", workingDays: [1, 2, 3, 4, 5, 6], allowanceApplies: true };
const SET_DAYS = { _id: "t2", name: "Mon+Sat", workingDays: [1, 6], allowanceApplies: false };
const timelines = new Map([["t1", STANDARD], ["t2", SET_DAYS]]);
const asg = (id = "t1", from = "2000-01-01") => [{ effectiveFrom: from, timelineId: id }];

const person = (over = {}) => ({ name: "Test", department: "CRE - Support", employmentType: "Full-time", joiningDate: null, exitDate: null, ...over });

// Build a month for a person with some marked days: marks = { "2026-11-03": "LC", "2026-11-04": { status: "LC", part: "first" } }
function month(profile, marks = {}, { ym = NOV, tl = STANDARD, assignments, holidays = [], compForAll = true } = {}) {
  const daysByDate = new Map(Object.entries(marks).map(([d, m]) => [d, typeof m === "string" ? { status: m } : m]));
  const holidaysByDate = new Map();
  for (const h of holidays) holidaysByDate.set(h.date, [...(holidaysByDate.get(h.date) || []), h]);
  const cells = R.monthCells(profile, ym, { assignments: assignments || asg(tl._id), timelines: new Map([[tl._id, tl], ...timelines]), daysByDate, holidaysByDate });
  const eligible = R.allowanceEligible(profile, tl);
  const opts = { eligible, compForAll };
  return { cells, eligible, summary: R.summarize(profile, cells, opts), totals: R.gridTotals(profile, cells, opts) };
}

// ---- the three November 2026 rows of the Sal – Regular tab -------------------------------------------------------------
test("Nov 2026 check: Rahul Bidlan, 2 leave days, 27,000 -> 26,100.00", () => {
  const m = month(person(), { "2026-11-03": "LC", "2026-11-04": "LE" });
  assert.equal(m.summary.S, 2);
  assert.equal(m.summary.T, 1);
  assert.equal(m.summary.U, 1);
  assert.equal(m.summary.V, 29);
  assert.equal(R.pay(m.summary, 27000).final, 26100);
});
test("Nov 2026 check: Harpreet Kaur, 3 leave days, 10,000 -> 9,333.33", () => {
  const m = month(person(), { "2026-11-03": "LC", "2026-11-04": "LC", "2026-11-05": "AU" });
  assert.equal(m.summary.S, 3);
  assert.equal(m.summary.U, 2);
  assert.equal(m.summary.V, 28);
  assert.equal(R.pay(m.summary, 10000).final, 9333.33);
});
test("Nov 2026 check: Bhumika Chaudhary, half a day, 23,000 -> 23,000.00", () => {
  const m = month(person(), { "2026-11-03": { status: "LC", part: "first" } });
  assert.equal(m.summary.S, 0.5);
  assert.equal(m.summary.U, 0);
  assert.equal(m.summary.V, 30);
  assert.equal(R.pay(m.summary, 23000).final, 23000);
});

// ---- Acceptance checklist -----------------------------------------------------------------------------------------------
test("Acceptance: a full-timer with 2 Casual Leaves and 1 WW day has 0 deductible days", () => {
  const m = month(person(), { "2026-11-03": "LC", "2026-11-04": "LC", "2026-11-08": "WW" }); // 8 Nov is a Sunday
  assert.equal(m.summary.P, 1);
  assert.equal(m.summary.U, 0);
});
test("Acceptance: a full-timer with 3 Short Leaves shows 0.5 leave days", () => {
  const m = month(person(), { "2026-11-03": "SL", "2026-11-04": "SL", "2026-11-05": "SL" });
  assert.equal(m.summary.I, 3);
  assert.equal(m.summary.S, 0.5);
  assert.equal(m.summary.U, 0); // the free day absorbs it
  assert.deepEqual({ F: m.totals.F, H: m.totals.H }, { F: 2, H: 1 }); // 1st and 2nd count as present, the 3rd as a half day
});
test("Acceptance: an intern with 1 Casual Leave has 1 deductible day (no free day)", () => {
  const m = month(person({ employmentType: "Intern" }), { "2026-11-03": "LC" });
  assert.equal(m.eligible, false);
  assert.equal(m.summary.T, 0);
  assert.equal(m.summary.U, 1);
  assert.equal(m.summary.V, 29);
});
test("Acceptance: an intern's every Short Leave is deducted as a half day", () => {
  const m = month(person({ employmentType: "Intern" }), { "2026-11-03": "SL", "2026-11-04": "SL" });
  assert.equal(m.summary.R, 0);
  assert.equal(m.summary.S, 1); // 0.5 * (0 + max(0, 2 - 0))
  assert.equal(m.summary.U, 1);
});
test("Acceptance: someone who joins on the 16th of a 30-day month with no leaves is paid salary / 30 x 15", () => {
  const m = month(person({ joiningDate: "2026-11-16" }), {});
  assert.equal(m.summary.Q, 15);
  assert.equal(m.summary.V, 15);
  assert.equal(R.pay(m.summary, 30000).final, 15000);
});
test("a leaver is paid up to the exit date", () => {
  const m = month(person({ exitDate: "2026-11-10" }), {});
  assert.equal(m.summary.Q, 20);
  assert.equal(m.summary.V, 10);
});
test("Acceptance: weekly offs come from the Timeline (a Mon + Sat mentor shows Weekly Off Tue-Fri and Sun)", () => {
  const m = month(person({ employmentType: "Part-time" }), {}, { tl: SET_DAYS });
  const code = (d) => m.cells.find((c) => c.date === d).code;
  assert.equal(code("2026-11-01"), "WO"); // Sun
  assert.equal(code("2026-11-02"), ""); // Mon: working, nothing marked yet
  for (const d of ["2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06"]) assert.equal(code(d), "WO"); // Tue-Fri
  assert.equal(code("2026-11-07"), ""); // Sat
  assert.equal(m.summary.N, 21); // 5 Mondays + 4 Saturdays are working days; the other 21 days are weekly offs
});
test("Weekly offs: a standard Mon-Sat person has the 5 Sundays of Nov 2026 off", () => {
  assert.equal(month(person(), {}).summary.N, 5);
});
test("Acceptance: company holidays fill in for the departments they apply to and never use the allowance", () => {
  const hol = [{ date: "2026-11-09", name: "Diwali", type: "full", appliesTo: ["Sales"] }, { date: "2026-11-10", name: "Founders day", type: "full", appliesTo: [] }];
  const cre = month(person({ department: "CRE - Support" }), { "2026-11-11": "LC" }, { holidays: hol });
  const sales = month(person({ department: "Sales" }), { "2026-11-11": "LC" }, { holidays: hol });
  assert.equal(cre.summary.O, 1); // only "everyone"
  assert.equal(sales.summary.O, 2);
  assert.equal(cre.summary.S, 1); // the holiday adds no leave days
  assert.equal(cre.summary.U, 0); // 1 leave covered by the 1 free day
});
test("a half-day company holiday counts 0.5 and is not a leave", () => {
  const m = month(person(), {}, { holidays: [{ date: "2026-11-12", name: "Half day", type: "half", appliesTo: [] }] });
  assert.equal(m.summary.O, 0.5);
  assert.equal(m.summary.S, 0);
});
test("a mid-month shift change keeps the old Timeline on earlier days", () => {
  const assignments = [{ effectiveFrom: "2000-01-01", timelineId: "t1" }, { effectiveFrom: "2026-11-16", timelineId: "t2" }];
  const m = month(person({ employmentType: "Part-time" }), {}, { assignments });
  const code = (d) => m.cells.find((c) => c.date === d).code;
  assert.equal(code("2026-11-03"), ""); // Tue on Standard Day
  assert.equal(code("2026-11-17"), "WO"); // Tue on Mon+Sat
});
test("an allowance-off Timeline means no free day even for a full-timer", () => {
  const half = { _id: "t3", name: "Half Shift", workingDays: [1, 2, 3, 4, 5, 6], allowanceApplies: false };
  const m = month(person(), { "2026-11-03": "LC" }, { tl: half });
  assert.equal(m.eligible, false);
  assert.equal(m.summary.U, 1);
});
test("comp days: interns earn them unless the switch is off", () => {
  const marks = { "2026-11-03": "LC", "2026-11-08": "WW" };
  assert.equal(month(person({ employmentType: "Intern" }), marks).summary.U, 0);
  assert.equal(month(person({ employmentType: "Intern" }), marks, { compForAll: false }).summary.U, 1);
});
test("Excel formula text matches the spec", () => {
  const f = R.salaryFormulas(2);
  assert.equal(f.S, "J2+K2+L2+M2+0.5*(H2+MAX(0,I2-R2))");
  assert.equal(f.U, "MAX(0,S2-T2-MAX(0,P2-Z2))");
  assert.equal(f.V, "F2-U2-Q2");
  assert.equal(f.X, 'IF(W2="","",W2/F2)');
  assert.equal(f.Y, 'IF(W2="","",ROUND(X2*V2,2))');
  assert.equal(R.SALARY_COLUMNS.length, 26);
  assert.equal(R.SALARY_COLUMNS[22][1], "Monthly Salary (₹)");
});

// ---- Leave request rules -------------------------------------------------------------------------------------------------
const TODAY = "2026-12-10"; // a Thursday
function ctxFor(profile, { used = {}, locked = [], busy = [], tl = STANDARD, onBehalf = false, holidays = [], max = 2 } = {}) {
  const eligible = R.allowanceEligible(profile, tl);
  const hol = new Map(holidays.map((h) => [h.date, [h]]));
  return {
    today: TODAY, profile, onBehalf, settings: { shortLeaveMaxHours: max },
    cellFor: (date) => R.cellOn(profile, date, undefined, hol.get(date), tl),
    isLocked: (ym) => locked.includes(ym),
    balance: () => R.balanceOf(eligible, used),
    busyDates: new Set(busy),
  };
}
const plan = (input, c) => R.planLeave({ reason: "family function", ...input }, c);

test("Acceptance: a 2nd Extra Holiday in the same month cannot be selected", () => {
  const p = person();
  assert.equal(plan({ type: "EH", startDate: "2026-12-14" }, ctxFor(p, { used: { EH: 0 } })).ok, true);
  const r = plan({ type: "EH", startDate: "2026-12-14" }, ctxFor(p, { used: { EH: 1 } }));
  assert.equal(r.ok, false);
  assert.match(r.error, /Paid Leave/);
});
test("Acceptance: a 3rd Short Leave in the same month cannot be selected", () => {
  const p = person();
  const base = { type: "SL", startDate: "2026-12-14", fromTime: "10:00", toTime: "11:30" };
  assert.equal(plan(base, ctxFor(p, { used: { SL: 1 } })).ok, true);
  assert.equal(plan(base, ctxFor(p, { used: { SL: 2 } })).ok, false);
});
test("Extra Holiday and Short Leave are for full-time staff only", () => {
  const intern = person({ employmentType: "Intern" });
  assert.equal(plan({ type: "EH", startDate: "2026-12-14" }, ctxFor(intern)).ok, false);
  assert.equal(plan({ type: "SL", startDate: "2026-12-14", fromTime: "10:00", toTime: "11:00" }, ctxFor(intern)).ok, false);
  assert.equal(plan({ type: "LC", startDate: "2026-12-14" }, ctxFor(intern)).ok, true);
});
test("Short Leave: needs a time slot no longer than the maximum (default 2 hours)", () => {
  const p = person();
  assert.equal(plan({ type: "SL", startDate: "2026-12-14" }, ctxFor(p)).ok, false);
  assert.equal(plan({ type: "SL", startDate: "2026-12-14", fromTime: "10:00", toTime: "12:30" }, ctxFor(p)).ok, false);
  assert.equal(plan({ type: "SL", startDate: "2026-12-14", fromTime: "10:00", toTime: "12:00" }, ctxFor(p)).ok, true);
  assert.equal(plan({ type: "SL", startDate: "2026-12-14", fromTime: "10:00", toTime: "12:30" }, ctxFor(p, { max: 3 })).ok, true);
  assert.equal(plan({ type: "SL", startDate: "2026-12-14", fromTime: "12:00", toTime: "11:00" }, ctxFor(p)).ok, false);
});
test("Casual leave over a range skips weekly offs and company holidays", () => {
  const p = person();
  const holidays = [{ date: "2026-12-16", name: "Event", type: "full", appliesTo: [] }];
  const r = plan({ type: "LC", startDate: "2026-12-14", endDate: "2026-12-20" }, ctxFor(p, { holidays })); // Mon..Sun
  assert.equal(r.ok, true);
  assert.deepEqual(r.dates.map((d) => d.date), ["2026-12-14", "2026-12-15", "2026-12-17", "2026-12-18", "2026-12-19"]); // 16 holiday, 20 Sunday
});
test("a single day that is a weekly off or holiday is refused", () => {
  const p = person();
  assert.match(plan({ type: "LC", startDate: "2026-12-13" }, ctxFor(p)).error, /weekly off/); // Sunday
  assert.match(plan({ type: "LC", startDate: "2026-12-16" }, ctxFor(p, { holidays: [{ date: "2026-12-16", name: "Event", type: "full", appliesTo: [] }] })).error, /holiday/);
});
test("half day: only for a single day", () => {
  const p = person();
  assert.equal(plan({ type: "LC", startDate: "2026-12-14", part: "first" }, ctxFor(p)).ok, true);
  assert.equal(plan({ type: "LC", startDate: "2026-12-14", endDate: "2026-12-15", part: "first" }, ctxFor(p)).ok, false);
});
test("planned leave can't be in the past; Emergency Leave may be earlier this month; not before this month", () => {
  const p = person();
  assert.equal(plan({ type: "LC", startDate: "2026-12-09" }, ctxFor(p)).ok, false);
  assert.equal(plan({ type: "LE", startDate: "2026-12-09" }, ctxFor(p)).ok, true);
  assert.equal(plan({ type: "LE", startDate: "2026-11-30" }, ctxFor(p)).ok, false);
});
test("a locked month, an overlapping leave, and a missing reason are refused (Coordinator may skip the reason)", () => {
  const p = person();
  assert.match(plan({ type: "LC", startDate: "2026-12-14" }, ctxFor(p, { locked: ["2026-12"] })).error, /locked/);
  assert.match(plan({ type: "LC", startDate: "2026-12-14" }, ctxFor(p, { busy: ["2026-12-14"] })).error, /already/);
  assert.equal(R.planLeave({ type: "LC", startDate: "2026-12-14" }, ctxFor(p)).ok, false);
  assert.equal(R.planLeave({ type: "LC", startDate: "2026-12-14" }, ctxFor(p, { onBehalf: true })).ok, true);
});
test("a leave outside the person's joining / exit dates is refused", () => {
  assert.equal(plan({ type: "LC", startDate: "2026-12-14" }, ctxFor(person({ joiningDate: "2026-12-20" }))).ok, false);
  assert.equal(plan({ type: "LC", startDate: "2026-12-14" }, ctxFor(person({ exitDate: "2026-12-12" }))).ok, false);
});
test("the approver can still approve a request whose day has passed (isDecision)", () => {
  const p = person();
  const input = { type: "LC", startDate: "2026-12-09", reason: "x" };
  assert.equal(R.planLeave(input, ctxFor(p)).ok, false);
  assert.equal(R.planLeave(input, { ...ctxFor(p), isDecision: true }).ok, true);
});

// ---- balance card -------------------------------------------------------------------------------------------------------
test("balance: full-timer starts the month with 1 Extra Holiday + 2 Short Leaves, no carry-forward", () => {
  const b = R.balanceOf(true, {});
  assert.deepEqual([b.EH.left, b.SL.left], [1, 2]);
  assert.deepEqual([R.balanceOf(true, { EH: 1, SL: 1 }).EH.left, R.balanceOf(true, { EH: 1, SL: 1 }).SL.left], [0, 1]);
  assert.deepEqual([R.balanceOf(false, {}).EH.total, R.balanceOf(false, {}).SL.total], [0, 0]);
});

// ---- helpers -----------------------------------------------------------------------------------------------------------
test("timings from the sheet become 24-hour times", () => {
  assert.deepEqual(R.parseTimings("9.30 – 6.30"), { start: "09:30", end: "18:30" });
  assert.deepEqual(R.parseTimings("12.30 – 9.30"), { start: "12:30", end: "21:30" });
  assert.deepEqual(R.parseTimings("10:00 – 7.30"), { start: "10:00", end: "19:30" });
  assert.deepEqual(R.parseTimings("10:30 - 8:30"), { start: "10:30", end: "20:30" });
  assert.deepEqual(R.parseTimings("9.30–3.30"), { start: "09:30", end: "15:30" });
  assert.equal(R.parseTimings("Mon & Sat"), null);
});
test("dates and months", () => {
  assert.equal(R.daysInMonth("2026-11"), 30);
  assert.equal(R.daysInMonth("2028-02"), 29);
  assert.equal(R.dowOf("2026-11-01"), 0);
  assert.equal(R.addMonths("2026-01", -1), "2025-12");
  assert.equal(R.addDays("2026-12-31", 1), "2027-01-01");
  assert.equal(R.isDate("2026-02-30"), false);
  assert.equal(R.editableMonth("2026-12", "2026-12-20"), true);
  assert.equal(R.editableMonth("2026-11", "2026-12-20"), true);
  assert.equal(R.editableMonth("2026-10", "2026-12-20"), false);
  assert.equal(R.todayIST(new Date("2026-12-20T20:00:00Z")), "2026-12-21"); // already tomorrow in India
});

// ---- Comp-Off, Short Leave slots, weekly-off marks, Paid Leave naming -------------------------------------------------------
test("Comp-Off is never deducted and counts as present on the grid", () => {
  const m = month(person(), { "2026-11-03": "CO", "2026-11-04": "CO" });
  assert.equal(m.summary.CO, 2);
  assert.equal(m.summary.U, 0);
  assert.equal(m.totals.F, 2);
});
test("Comp-Offs use up the comp days earned on worked weekly offs; only the rest offsets other deductions", () => {
  // 1 worked Sunday (WW) + 1 Comp-Off: the comp day is spent, so 2 Casual Leaves leave 1 deductible after the free Paid Leave day
  const m = month(person(), { "2026-11-08": "WW", "2026-11-09": "CO", "2026-11-03": "LC", "2026-11-04": "LC" });
  assert.equal(m.summary.U, 1);
  // without the Comp-Off the worked Sunday still offsets one day
  assert.equal(month(person(), { "2026-11-08": "WW", "2026-11-03": "LC", "2026-11-04": "LC" }).summary.U, 0);
});
test("Short Leave morning / evening still count as Short Leaves (2 free a month)", () => {
  const m = month(person(), { "2026-11-03": { status: "SL", part: "first" }, "2026-11-04": { status: "SL", part: "second" }, "2026-11-05": { status: "SL", part: "first" } });
  assert.equal(m.summary.I, 3);
  assert.equal(m.summary.S, 0.5);
  assert.equal(m.cells.find((c) => c.date === "2026-11-03").part, "first");
});
test("a mark on a weekly off keeps the weekly off as the day underneath", () => {
  const sun = month(person(), { "2026-11-08": "LC" }).cells.find((c) => c.date === "2026-11-08");
  assert.equal(sun.code, "LC");
  assert.equal(sun.base, "WO");
  assert.deepEqual(R.GRID_WEEKLYOFF_CODES, ["WW", "LC", "LE", "SL"]);
  assert.ok(R.GRID_WORKDAY_CODES.includes("CO"));
  assert.equal(R.STATUS.EH, "Paid Leave");
});
test("a Sunday Casual Leave counts as a leave day like any other", () => {
  assert.equal(month(person({ employmentType: "Intern" }), { "2026-11-08": "LC" }).summary.U, 1);
});

test("attendance score: only marked working days, free Short Leaves first, paid leave and comp-off left out", () => {
  const { cells } = month(person(), {
    "2026-11-02": "F", "2026-11-03": "H", "2026-11-04": "SL", "2026-11-05": "SL", "2026-11-06": "SL",
    "2026-11-07": "EH", "2026-11-09": "CO", "2026-11-10": "AU", "2026-11-11": { status: "LC", part: "first" }, "2026-11-12": "LE",
    "2026-11-15": "WW", // Sunday: not a working day
  });
  const s = R.attendanceScore(cells, { eligible: true, from: "2026-11-01", to: "2026-11-16", today: "2026-11-16" });
  // due: F H SL SL SL AU LC LE = 8 · present: 1 + .5 + 1 + 1 + .5 + 0 + .5 + 0 · unmarked: 13th and 14th (today, the 16th, is not late yet)
  assert.deepEqual(s, { due: 8, present: 4.5, unmarked: 2 });
  // a Short Leave earlier in the month still uses up a free one when only a later week is scored
  assert.equal(R.attendanceScore(cells, { eligible: true, from: "2026-11-06", to: "2026-11-06", today: "2026-11-16" }).present, 0.5);
});
