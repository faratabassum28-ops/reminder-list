// Due-date rules of New Order FMS (pure functions, unit-tested). They replace the "Planned" formulas of the sheet.
// All clock times are India time. A working day is any day that is not a Sunday and not a listed holiday.
const IST = 330 * 60000;
const DAY = 864e5;

const wall = (d) => new Date(+new Date(d) + IST); // read with getUTC* to get the India wall clock
const real = (w) => new Date(+w - IST);
export const dayKey = (d) => wall(d).toISOString().slice(0, 10);
const isOff = (w, holidays) => w.getUTCDay() === 0 || holidays.has(w.toISOString().slice(0, 10));

// Same as WORKDAY.INTL(date, n, "0000001", holidays): n = 0 returns the same day. The clock time is kept.
export function addWorkdays(date, n, holidays = new Set()) {
  let w = wall(date);
  for (let left = n; left > 0; ) {
    w = new Date(+w + DAY);
    if (!isOff(w, holidays)) left--;
  }
  return real(w);
}

export function atTime(date, hour, minute = 0) {
  const w = wall(date);
  w.setUTCHours(hour, minute, 0, 0);
  return real(w);
}

// The first Thursday on or after the date; strictly after it when `after` is true.
export function thursday(date, after = false) {
  const w = wall(date);
  let add = (4 - w.getUTCDay() + 7) % 7;
  if (after && add === 0) add = 7;
  return real(new Date(+w + add * DAY));
}

// "N hours later, inside office hours (10:00-18:00)". Outside them: the next working day, carrying the overshoot.
export function officeHoursLater(date, hours, holidays = new Set()) {
  const t = new Date(+new Date(date) + hours * 36e5);
  const w = wall(t), h = w.getUTCHours(), m = w.getUTCMinutes();
  if (!isOff(w, holidays) && h >= 10 && h < 18) return t;
  if (!isOff(w, holidays) && h < 10) return atTime(t, 10, m);
  const carry = h >= 18 ? Math.min(h - 18, 7) : 0;
  return atTime(addWorkdays(date, 1, holidays), 10 + carry, m);
}

/**
 * When a step is due.
 * rule: the step's `due` from pipelines.js
 * ctx:  { ts (record created), prev (when the previous step was logged), prevDue, anchor (date given at intake), holidays }
 */
export function dueFor(rule, { ts, prev, prevDue, anchor, holidays = new Set() }) {
  const base = rule.from === "ts" ? ts : rule.from === "prevDue" ? prevDue || prev || ts : prev || ts;
  switch (rule.type) {
    case "workdays": return addWorkdays(base, rule.n, holidays);
    case "officeHours": return officeHoursLater(base, rule.hours, holidays);
    case "dayAt": return atTime(addWorkdays(base, rule.n, holidays), rule.hour);
    case "thursdayAt": return atTime(thursday(base, !!rule.after), rule.hour);
    case "anchorAt": return atTime(anchor || base, rule.hour);
    default: throw new Error(`Unknown due rule "${rule.type}"`);
  }
}
