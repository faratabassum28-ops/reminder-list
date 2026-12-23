// Attendance — the business rules, as PURE functions (no database, no Express), so they can be unit-tested against the
// examples in the "MySoul Attendance App — Build Spec" (see test/rules.test.mjs).
//
// Dates are plain "YYYY-MM-DD" strings in India time (IST). Months are "YYYY-MM". Day of week: 0 = Sunday ... 6 = Saturday.

export const TZ = "Asia/Kolkata";

// ---- statuses -------------------------------------------------------------------------------------------------------
// Stored on a day (AttDay.status). Derived cells (weekly off, company holiday, not employed, unmarked) are never stored.
export const STATUS = {
  F: "Present",
  H: "Half Day",
  SL: "Short Leave",
  EH: "Paid Leave",
  LC: "Leave – Casual",
  LE: "Leave – Emergency",
  AU: "Absent – Unapproved",
  WW: "Worked on Weekly Off",
  CO: "Comp-Off",
};
export const STORED_CODES = Object.keys(STATUS);
export const LEAVE_TYPES = ["EH", "SL", "LC", "LE"]; // what a Leave Request can be
export const LEAVE_LABEL = { EH: "Paid Leave", SL: "Short Leave", LC: "Casual Leave", LE: "Emergency Leave" };
// What the Coordinator can put on an ordinary working day / on a weekly off or holiday (spec: "What the Coordinator marks").
// Comp-Off (CO) = a day off taken against extra work: never deducted. Short Leave on the grid can be a Morning (part "first") or Evening (part "second") slot.
export const GRID_WORKDAY_CODES = ["F", "H", "SL", "LC", "LE", "AU", "CO"];
export const GRID_OFFDAY_CODES = ["WW"]; // company holiday: the only mark is "worked"
// A weekly off (e.g. Sunday): Present (stored as WW = worked on the weekly off), Casual Leave, Emergency Leave, Short Leave.
export const GRID_WEEKLYOFF_CODES = ["WW", "LC", "LE", "SL"];
export const EMPLOYMENT_TYPES = ["Full-time", "Part-time", "Intern", "Probation"];
export const WORK_MODES = ["WFH", "In Office", "Hybrid"];

// Defaults for the two "still open" questions of the spec (Admin can change them in Settings).
export const DEFAULT_SETTINGS = {
  shortLeaveMaxHours: 2, // longest a single Short Leave may be
  compForAll: true, // interns / probation / part-timers also earn comp days from a worked Sunday (WW)
};
export const ALLOWANCE = { EH: 1, SL: 2 }; // per calendar month, full-time only, never carried forward

// ---- dates ----------------------------------------------------------------------------------------------------------
const pad = (n) => String(n).padStart(2, "0");
export const todayIST = (now = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
export const isDate = (s) => {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + "T00:00:00Z");
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};
export const isMonth = (s) => typeof s === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(s);
export const monthOf = (date) => date.slice(0, 7);
export const daysInMonth = (ym) => new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).getUTCDate();
export const monthStart = (ym) => `${ym}-01`;
export const monthEnd = (ym) => `${ym}-${pad(daysInMonth(ym))}`;
export const dowOf = (date) => new Date(date + "T00:00:00Z").getUTCDay();
export const dayDiff = (a, b) => Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 86400000);
export const addDays = (date, n) => new Date(new Date(date + "T00:00:00Z").getTime() + n * 86400000).toISOString().slice(0, 10);
export const addMonths = (ym, n) => {
  const t = Number(ym.slice(0, 4)) * 12 + (Number(ym.slice(5, 7)) - 1) + n;
  return `${Math.floor(t / 12)}-${pad((t % 12) + 1)}`;
};
export const monthDates = (ym) => Array.from({ length: daysInMonth(ym) }, (_, i) => `${ym}-${pad(i + 1)}`);
export function eachDate(start, end) {
  const out = [];
  for (let d = start; d <= end; d = addDays(d, 1)) out.push(d);
  return out;
}
// The Coordinator may correct the current month, and the previous month until Admin locks it (the Admin locks on the 1st).
export const editableMonth = (ym, today) => ym === monthOf(today) || ym === addMonths(monthOf(today), -1);

// ---- time helpers ---------------------------------------------------------------------------------------------------
export const isTime = (s) => typeof s === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
export const minutes = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

// "9.30 – 6.30", "12.30 - 9.30", "10:00 – 7.30", "9.30-3.30" -> { start: "09:30", end: "18:30" } (an end that is not after the start is PM).
export function parseTimings(text) {
  const m = String(text || "").match(/(\d{1,2})\s*[.:]\s*(\d{2})\s*(am|pm)?\s*(?:-|–|—|to)\s*(\d{1,2})\s*[.:]?\s*(\d{2})?\s*(am|pm)?/i);
  if (!m) return null;
  let sh = Number(m[1]), sm = Number(m[2]), eh = Number(m[4]), em = Number(m[5] || 0);
  if (m[3]?.toLowerCase() === "pm" && sh < 12) sh += 12;
  if (m[6]?.toLowerCase() === "pm" && eh < 12) eh += 12;
  if (!m[6] && (eh * 60 + em <= sh * 60 + sm) && eh < 12) eh += 12;
  if (sh > 23 || eh > 23 || sm > 59 || em > 59) return null;
  return { start: `${pad(sh)}:${pad(sm)}`, end: `${pad(eh)}:${pad(em)}` };
}

// ---- who works when -------------------------------------------------------------------------------------------------
// assignments: [{ effectiveFrom, timelineId }]; timelines: Map(id -> timeline). The latest assignment that has started wins, so
// someone who changes shift mid-month keeps the old Timeline on earlier days. Before the first assignment, the first one applies.
export function timelineOn(assignments, timelines, date) {
  if (!assignments?.length) return null;
  const sorted = [...assignments].sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? -1 : a.effectiveFrom > b.effectiveFrom ? 1 : 0));
  let pick = sorted[0];
  for (const a of sorted) if (a.effectiveFrom <= date) pick = a;
  return timelines.get(String(pick.timelineId)) || null;
}

export const isEmployed = (profile, date) => (!profile.joiningDate || date >= profile.joiningDate) && (!profile.exitDate || date <= profile.exitDate);
export const holidayApplies = (h, profile) => !h.appliesTo?.length || h.appliesTo.includes(profile.department);

// Full-time staff on a Timeline that has the allowance switched on get 1 Paid Leave + 2 Short Leaves a month.
export const allowanceEligible = (profile, timeline) => profile.employmentType === "Full-time" && timeline?.allowanceApplies !== false;

// One day of one person's row. Codes: a stored status, or derived "NA" (not employed), "WO" weekly off, "CH" company holiday,
// "HH" half-day company holiday, or "" (nothing marked yet).
//   stored: the AttDay row for that date (or undefined) · holidays: the holidays on that date · timeline: the Timeline in force that day
export function cellOn(profile, date, stored, holidays, timeline) {
  if (!isEmployed(profile, date)) return { code: "NA", derived: true };
  // What the day is without any mark: a weekly off, a holiday, or an ordinary working day.
  const workingDays = timeline?.workingDays || [1, 2, 3, 4, 5, 6];
  const applicable = (holidays || []).filter((h) => holidayApplies(h, profile));
  let base;
  if (!workingDays.includes(dowOf(date))) base = { code: "WO", derived: true };
  else if (applicable.some((h) => h.type !== "half")) base = { code: "CH", derived: true, name: applicable.find((h) => h.type !== "half").name };
  else if (applicable.length) base = { code: "HH", derived: true, name: applicable[0].name };
  else base = { code: "", derived: true };
  if (stored) return { code: stored.status, part: stored.part || "full", fromTime: stored.fromTime || "", toTime: stored.toTime || "", leaveId: stored.leaveRequestId ? String(stored.leaveRequestId) : null, by: stored.updatedByName || "", at: stored.updatedAt || null, base: base.code };
  return base;
}

// A person's whole month: [{ date, ...cell }]
export function monthCells(profile, ym, { assignments, timelines, daysByDate, holidaysByDate }) {
  return monthDates(ym).map((date) => ({ date, ...cellOn(profile, date, daysByDate?.get(date), holidaysByDate?.get(date), timelineOn(assignments, timelines, date)) }));
}

// ---- the month's numbers (columns F..V of the salary sheet) ---------------------------------------------------------
const halfOrFull = (cell) => (cell.part === "first" || cell.part === "second" ? 0.5 : 1);

export function summarize(profile, cells, { eligible, compForAll = true }) {
  const n = { G: 0, H: 0, I: 0, J: 0, K: 0, L: 0, M: 0, N: 0, O: 0, P: 0, Q: 0, CO: 0 };
  for (const c of cells) {
    switch (c.code) {
      case "F": n.G += 1; break;
      case "H": n.H += 1; break;
      case "SL": n.I += 1; break;
      case "EH": n.J += 1; break;
      case "LC": n.K += halfOrFull(c); break;
      case "LE": n.L += halfOrFull(c); break;
      case "AU": n.M += 1; break;
      case "WO": n.N += 1; break;
      case "CH": n.O += 1; break;
      case "HH": n.O += 0.5; break;
      case "WW": n.P += 1; break;
      case "NA": n.Q += 1; break;
      case "CO": n.CO += 1; break;
      default: break;
    }
  }
  if (!compForAll && profile.employmentType !== "Full-time") n.P = 0;
  const F = cells.length;
  const R = eligible ? ALLOWANCE.SL : 0;
  const T = eligible ? ALLOWANCE.EH : 0;
  // Exactly the Excel formulas of the export (so the page, the file and the spec agree).
  const S = n.J + n.K + n.L + n.M + 0.5 * (n.H + Math.max(0, n.I - R));
  // Comp days earned (worked weekly offs) are first used up by Comp-Offs taken; only what is left offsets other deductions.
  const U = Math.max(0, S - T - Math.max(0, n.P - n.CO));
  const V = F - U - n.Q;
  return { F, ...n, R, T, S, U, V };
}

export function pay(summary, monthlySalary) {
  if (monthlySalary === "" || monthlySalary === null || monthlySalary === undefined) return { perDay: null, final: null };
  const perDay = Number(monthlySalary) / summary.F;
  return { perDay, final: Math.round(perDay * summary.V * 100) / 100 };
}

// The live F / H / L totals at the right of each grid row. F counts free Short Leaves as present (1st and 2nd for full-timers);
// H includes Short Leaves beyond the free ones; L is every leave day (halves count 0.5).
export function gridTotals(profile, cells, opts) {
  const s = summarize(profile, cells, opts);
  return {
    F: s.G + s.CO + Math.min(s.I, s.R), // free Short Leaves and Comp-Offs count as present
    H: s.H + Math.max(0, s.I - s.R),
    L: s.J + s.K + s.L + s.M,
    WW: s.P,
  };
}

// ---- attendance score (company Team Performance) --------------------------------------------------------------------
// One person's cells for a WHOLE month, counted between `from` and `to`. Only marked working days are scored.
// Present and free Short Leaves = 1, Half Day and extra Short Leaves = 0.5, a half-day Casual / Emergency leave = 0.5,
// a full one and Absent = 0. Paid Leave and Comp-Off are left out. Unmarked days before today are only counted as `unmarked`.
export function attendanceScore(cells, { eligible, from, to, today }) {
  let due = 0, present = 0, unmarked = 0, shortLeaves = 0;
  const free = eligible ? ALLOWANCE.SL : 0;
  for (const c of cells) {
    if (c.code === "SL") shortLeaves += 1; // counted from the start of the month, so the free ones are the first ones
    if (c.date < from || c.date > to) continue;
    const base = c.derived ? c.code : c.base;
    if (base === "WO" || base === "CH" || base === "NA") continue;
    if (c.derived) { if (c.date < today) unmarked += 1; continue; } // "" or half-day holiday with no mark
    if (c.code === "EH" || c.code === "CO") continue;
    const weight = base === "HH" ? 0.5 : 1;
    let got = 0;
    if (c.code === "F" || c.code === "WW") got = 1;
    else if (c.code === "H") got = 0.5;
    else if (c.code === "SL") got = shortLeaves <= free ? 1 : 0.5;
    else if ((c.code === "LC" || c.code === "LE") && c.part !== "full") got = 0.5;
    due += weight;
    present += got * weight;
  }
  return { due, present, unmarked };
}

// ---- allowance balance ----------------------------------------------------------------------------------------------
// used = Paid Leaves / Short Leaves already on the month's grid (approved or marked by the Coordinator) + still-Pending requests.
export function balanceOf(eligible, used) {
  const mk = (type) => {
    const total = eligible ? ALLOWANCE[type] : 0;
    const u = used?.[type] || 0;
    return { total, used: u, left: Math.max(0, total - u) };
  };
  return { eligible: !!eligible, EH: mk("EH"), SL: mk("SL") };
}

// ---- leave requests -------------------------------------------------------------------------------------------------
// Check a new Leave Request and work out the days it lands on. Pure: everything it needs comes in through `ctx`.
//   ctx.today · ctx.profile · ctx.cellFor(date) -> derived/stored cell · ctx.isLocked(month) · ctx.balance(month) -> balanceOf(...)
//   ctx.busyDates: Set of dates that already carry a leave (Pending or Approved request, or a leave on the grid)
//   ctx.settings: { shortLeaveMaxHours } · ctx.onBehalf: Coordinator / Admin filing for someone else (reason optional)
//   ctx.isDecision: the approver is deciding an existing request (skips the "how far back" rules)
// Returns { ok: true, dates: [{ date, part }], normalized } or { ok: false, error }.
export function planLeave(input, ctx) {
  const fail = (error) => ({ ok: false, error });
  const type = String(input.type || "");
  if (!LEAVE_TYPES.includes(type)) return fail("Pick a leave type");
  const startDate = input.startDate;
  if (!isDate(startDate)) return fail("Pick the leave date");
  const single = type === "EH" || type === "SL";
  const endDate = single ? startDate : input.endDate || startDate;
  if (!isDate(endDate)) return fail("The end date is not valid");
  if (single && input.endDate && input.endDate !== startDate) return fail(`${LEAVE_LABEL[type]} is for a single day`);
  if (endDate < startDate) return fail("The end date is before the start date");
  if (dayDiff(startDate, endDate) > 30) return fail("A request can cover at most 31 days");

  const reason = String(input.reason || "").trim().slice(0, 500);
  if (!reason && !ctx.onBehalf) return fail("Add a short reason");

  let part = String(input.part || "full");
  if (!["full", "first", "second"].includes(part)) return fail("Choose full day, first half or second half");
  if (type === "EH") part = "full";
  if (type === "SL") part = "full";
  if (part !== "full" && startDate !== endDate) return fail("A half day can only be one day");

  let fromTime = "", toTime = "";
  if (type === "SL") {
    fromTime = String(input.fromTime || ""); toTime = String(input.toTime || "");
    if (!isTime(fromTime) || !isTime(toTime)) return fail("Enter the Short Leave from and to time");
    if (minutes(toTime) <= minutes(fromTime)) return fail("The Short Leave must end after it starts");
    const max = ctx.settings?.shortLeaveMaxHours ?? DEFAULT_SETTINGS.shortLeaveMaxHours;
    if (minutes(toTime) - minutes(fromTime) > max * 60) return fail(`A Short Leave can be at most ${max} hour${max === 1 ? "" : "s"}`);
  }

  // How far back a request may reach: planned leave (Paid Leave, Casual) from today; Short / Emergency Leave from the start of this month.
  // (Not re-checked when the approver decides: approving a request whose day has since passed is fine.)
  if (!ctx.isDecision) {
    const thisMonthStart = monthStart(monthOf(ctx.today));
    if ((type === "EH" || type === "LC") && startDate < ctx.today) return fail(`${LEAVE_LABEL[type]} is planned leave: pick today or a later date`);
    if (startDate < thisMonthStart) return fail("That date is in a closed month. Ask the Coordinator.");
  }

  // The days it lands on: working days only (weekly offs and company holidays are skipped, they are not leave).
  const dates = [];
  for (const date of eachDate(startDate, endDate)) {
    const cell = ctx.cellFor(date);
    if (cell.code === "NA") { if (single || startDate === endDate) return fail(`${date} is outside the person's joining / exit dates`); continue; }
    if (cell.code === "WO") { if (startDate === endDate) return fail("That day is a weekly off, so no leave is needed"); continue; }
    if (cell.code === "CH") { if (startDate === endDate) return fail(`That day is a company holiday${cell.name ? ` (${cell.name})` : ""}`); continue; }
    dates.push({ date, part });
  }
  if (!dates.length) return fail("Every day in that range is a weekly off, holiday or outside employment");

  for (const { date } of dates) {
    if (ctx.isLocked(monthOf(date))) return fail(`${monthOf(date)} is locked. Ask Admin to unlock it.`);
    if (ctx.busyDates?.has(date)) return fail(`There is already a leave on ${date}`);
  }

  if (type === "EH" || type === "SL") {
    const b = ctx.balance(monthOf(startDate));
    if (!b.eligible) return fail(`${LEAVE_LABEL[type]} is only for full-time team members`);
    if (b[type].left < 1) return fail(type === "EH" ? "The Paid Leave for that month is already used" : "Both Short Leaves for that month are already used");
  }
  return { ok: true, dates, normalized: { type, startDate, endDate, part, fromTime, toTime, reason } };
}

// ---- Excel export columns (kept here so the file and the page can never drift apart) ---------------------------------
export const SALARY_COLUMNS = [
  ["A", "S No"], ["B", "Name"], ["C", "Department"], ["D", "Employment Type"], ["E", "Timeline"], ["F", "Days in Month"],
  ["G", "Present (F)"], ["H", "Half Days"], ["I", "Short Leaves"], ["J", "Paid Leave"], ["K", "Casual Leave"], ["L", "Emergency Leave"],
  ["M", "Absent – Unapproved"], ["N", "Weekly Offs"], ["O", "Company Holidays"], ["P", "Weekly Offs Worked (comp days)"], ["Q", "Not Employed Days"],
  ["R", "Free Short Leaves"], ["S", "Leave Days"], ["T", "Paid Leave Allowance"], ["U", "Deductible Days"], ["V", "Payable Days"],
  ["W", "Monthly Salary (₹)"], ["X", "Per Day Salary (₹)"], ["Y", "Final Salary (₹)"], ["Z", "Comp-Offs Taken"],
];
export const salaryFormulas = (r) => ({
  S: `J${r}+K${r}+L${r}+M${r}+0.5*(H${r}+MAX(0,I${r}-R${r}))`,
  U: `MAX(0,S${r}-T${r}-MAX(0,P${r}-Z${r}))`,
  V: `F${r}-U${r}-Q${r}`,
  X: `IF(W${r}="","",W${r}/F${r})`,
  Y: `IF(W${r}="","",ROUND(X${r}*V${r},2))`,
});
