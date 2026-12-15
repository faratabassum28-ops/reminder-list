// Closer performance — pure calculation (no database), so it can be tested on its own.
//
// A week runs TUESDAY -> MONDAY. Everything is counted per closer:
//   assigned   leads handed to the closer in the period          (lead.assignedAt, else the day it came in)
//   reached    of those, leads where somebody actually picked up (at least one call that is not DNP / Out of service / Invalid / Wrong number)
//   converted  enrollments tagged to the closer in the revenue sheet ("Closed By"), by Enrolled date
//   received   money received on those enrollments (Amount Received)      fee = their programme fee
// "converted" and "received" do not have to come from the leads assigned in the same week: they are what the closer closed that week.

const DAY = 864e5;
export const WEEK_STARTS_ON = 2; // 0 = Sunday ... 2 = Tuesday

const dowOf = (ymd) => new Date(ymd + "T00:00:00Z").getUTCDay();
export const addDays = (ymd, n) => new Date(new Date(ymd + "T00:00:00Z").getTime() + n * DAY).toISOString().slice(0, 10);
export const weekStart = (ymd) => addDays(ymd, -((dowOf(ymd) - WEEK_STARTS_ON + 7) % 7)); // the Tuesday on or before this date
export const ymdIn = (d, offMin = 330) => new Date(new Date(d).getTime() + offMin * 6e4).toISOString().slice(0, 10);
export const monthStart = (ymd) => ymd.slice(0, 8) + "01";
export const addMonths = (ymd, n) => { const [y, m] = ymd.split("-").map(Number); return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 10); }; // ymd = a first of the month
export const monthEnd = (ymd) => addDays(addMonths(monthStart(ymd), 1), -1);
const isYmd = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v || "");
const r2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
const pct = (a, b) => (b ? Math.round((a / b) * 100) : null);

const blank = () => ({ assigned: 0, reached: 0, converted: 0, received: 0, fee: 0 });
const add = (a, b) => { for (const k of Object.keys(a)) a[k] += b[k] || 0; return a; };
const done = (t) => ({ ...t, received: r2(t.received), fee: r2(t.fee), reachedPct: pct(t.reached, t.assigned), convertedPct: pct(t.converted, t.assigned) });

/**
 * @param leads     [{ assignedTo, assignedAt, ts, createdAt, fus: [{ status, actual }] }]
 * @param people    [{ name, admin }]   the people on the team (everyone gets a row, even with no work yet)
 * @param revenue   [{ date: "YYYY-MM-DD", closedBy, notTagged, programFee, amountReceived }]
 * @param week      any date (YYYY-MM-DD) inside the week to show; default = today
 * @param today     today's date (YYYY-MM-DD)
 * @param notReached  statuses that mean "nobody picked up / wrong person"
 * @param weeks     how many weeks (or months) of history to return (the shown one is the last)
 * @param mode      "week" (Tuesday -> Monday, default) or "month" (1st -> last day of the calendar month)
 */
export function closerPerformance({ leads = [], people = [], revenue = [], week, today, notReached = [], weeks = 6, offMin = 330, mode = "week", aliases = {} }) {
  today = isYmd(today) ? today : ymdIn(new Date(), offMin);
  const month = mode === "month";
  const startOf = month ? monthStart : weekStart;
  const endOf = (st) => (month ? monthEnd(st) : addDays(st, 6));
  const stepBy = (st, k) => (month ? addMonths(st, k) : addDays(st, 7 * k)); // k periods forward (negative = back)
  const current = startOf(today);
  let from = startOf(isYmd(week) ? week : today);
  if (from > current) from = current; // no future periods
  const to = endOf(from);
  const nWeeks = Math.min(12, Math.max(1, weeks));
  const histFrom = stepBy(from, -(nWeeks - 1));
  const nDays = Math.round((new Date(to + "T00:00:00Z") - new Date(from + "T00:00:00Z")) / DAY) + 1;
  const days = Array.from({ length: nDays }, (_, i) => addDays(from, i));
  const miss = new Set(notReached.map((s) => String(s).toLowerCase()));

  // ---- who is a closer: the team, plus anybody who was handed leads in the period ----
  const closers = new Map(); // lower-case name -> { name, admin, byDay: Map(ymd -> totals) }
  const closer = (name, admin = false) => {
    const k = String(name || "").trim().toLowerCase();
    if (!k) return null;
    if (!closers.has(k)) closers.set(k, { name: String(name).trim(), admin, byDay: new Map() });
    return closers.get(k);
  };
  for (const p of people) closer(p.name, !!p.admin);
  const slot = (c, ymd) => { let t = c.byDay.get(ymd); if (!t) c.byDay.set(ymd, (t = blank())); return t; };

  // ---- leads assigned (and reached) ----
  for (const l of leads) {
    const at = l.assignedAt || l.ts || l.createdAt;
    if (!at || !String(l.assignedTo || "").trim()) continue;
    const d = ymdIn(at, offMin);
    if (d < histFrom || d > to) continue;
    const c = closer(l.assignedTo);
    const t = slot(c, d);
    t.assigned++;
    if ((l.fus || []).some((f) => f.actual && f.status && !miss.has(String(f.status).toLowerCase()))) t.reached++;
  }

  // ---- enrollments: the revenue sheet names the closer, so match it to a team member (exact name, else a UNIQUE first name) ----
  const firstOf = (n) => String(n).trim().toLowerCase().split(/\s+/)[0];
  const byFirst = new Map();
  for (const c of closers.values()) { const f = firstOf(c.name); byFirst.set(f, [...(byFirst.get(f) || []), c]); }
  const alias = new Map(Object.entries(aliases || {}).map(([a, b]) => [String(a).trim().toLowerCase(), String(b).trim().toLowerCase()]));
  const match = (name) => {
    let k = String(name || "").trim().toLowerCase();
    if (!k) return null;
    if (alias.has(k) && closers.has(alias.get(k))) return closers.get(alias.get(k)); // Settings → "Sheet name = team member" (spelling differences)
    if (closers.has(k)) return closers.get(k);
    const hit = byFirst.get(firstOf(k));
    return hit && hit.length === 1 ? hit[0] : null;
  };
  const other = { byDay: new Map(), names: new Set() }; // enrollments nobody on the team can be matched to ("Not Tagged", people who left …)
  for (const r of revenue) {
    if (!r.date || r.date < histFrom || r.date > to) continue;
    const c = r.notTagged ? null : match(r.closedBy);
    const t = c ? slot(c, r.date) : (other.byDay.get(r.date) || (other.byDay.set(r.date, blank()), other.byDay.get(r.date)));
    t.converted++; t.received += Number(r.amountReceived) || 0; t.fee += Number(r.programFee) || 0;
    if (!c) other.names.add(r.notTagged ? "Not tagged" : r.closedBy);
  }

  // ---- roll up ----
  const sum = (byDay, a, b) => { const t = blank(); for (const [d, v] of byDay) if (d >= a && d <= b) add(t, v); return t; };
  const weekStarts = Array.from({ length: nWeeks }, (_, i) => stepBy(histFrom, i)); // the start of each period (a Tuesday, or the 1st of a month)
  const shape = (byDay) => ({
    ...done(sum(byDay, from, to)),
    perDay: days.map((d) => done(byDay.get(d) || blank())),
    history: weekStarts.map((w) => ({ from: w, ...done(sum(byDay, w, endOf(w))) })),
  });
  const rows = [...closers.values()].map((c) => ({ name: c.name, admin: c.admin, ...shape(c.byDay) }))
    // people with nothing to show in the whole window are dropped, except non-admin callers (they are on the board even before their first lead)
    .filter((r) => !r.admin || r.assigned || r.converted || r.history.some((h) => h.assigned || h.converted))
    .sort((a, b) => b.received - a.received || b.converted - a.converted || b.assigned - a.assigned || a.name.localeCompare(b.name));

  const everyone = new Map();
  for (const c of closers.values()) for (const [d, v] of c.byDay) add(everyone.get(d) || (everyone.set(d, blank()), everyone.get(d)), v);
  for (const [d, v] of other.byDay) add(everyone.get(d) || (everyone.set(d, blank()), everyone.get(d)), v);

  return {
    mode: month ? "month" : "week",
    today, from, to, days,
    prevWeek: month ? monthStart(addDays(from, -1)) : addDays(from, -7), nextWeek: from < current ? stepBy(from, 1) : null, // (named "week" for both modes)
    isCurrent: from === current,
    weekStarts, periodStarts: weekStarts, periodEnds: weekStarts.map(endOf),
    reachedNote: "Connected = somebody actually picked up (any call that is not " + (notReached.join(" / ") || "unanswered") + ")",
    rows,
    team: shape(everyone),
    other: other.byDay.size ? { names: [...other.names].sort(), ...shape(other.byDay) } : null,
  };
}

/**
 * Everything behind ONE closer's numbers for the period shown, so the team can cross-check the table line by line.
 * Uses exactly the same period, the same "Closed By" matching and the same "connected" rule as closerPerformance(), so the
 * lists add up to the figures on the page.
 *   name = a closer's name, or "__other" for enrollments nobody on the team could be matched to.
 * @returns { name, from, to, summary, enrollments: [...], leads: [...], closedByNames }
 */
export function closerDetail({ name, leads = [], people = [], revenue = [], week, today, notReached = [], offMin = 330, mode = "week", aliases = {} }) {
  today = isYmd(today) ? today : ymdIn(new Date(), offMin);
  const month = mode === "month", startOf = month ? monthStart : weekStart, current = startOf(today);
  let from = startOf(isYmd(week) ? week : today);
  if (from > current) from = current;
  const to = month ? monthEnd(from) : addDays(from, 6);
  const miss = new Set(notReached.map((s) => String(s).toLowerCase()));
  const want = String(name || "").trim().toLowerCase(), other = want === "__other";

  // the same set of closers as the table (team + anybody handed leads in the period)
  const closers = new Map();
  for (const p of people) { const k = String(p.name || "").trim().toLowerCase(); if (k && !closers.has(k)) closers.set(k, { name: String(p.name).trim() }); }
  const inWindow = (l) => { const at = l.assignedAt || l.ts || l.createdAt; if (!at || !String(l.assignedTo || "").trim()) return null; const d = ymdIn(at, offMin); return d >= from && d <= to ? d : null; };
  for (const l of leads) if (inWindow(l)) { const k = String(l.assignedTo).trim().toLowerCase(); if (!closers.has(k)) closers.set(k, { name: String(l.assignedTo).trim() }); }
  const firstOf = (n) => String(n).trim().toLowerCase().split(/\s+/)[0];
  const byFirst = new Map();
  for (const [k, c] of closers) { const f = firstOf(c.name); byFirst.set(f, [...(byFirst.get(f) || []), k]); }
  const alias = new Map(Object.entries(aliases || {}).map(([a, b]) => [String(a).trim().toLowerCase(), String(b).trim().toLowerCase()]));
  const matchKey = (n) => {
    const k = String(n || "").trim().toLowerCase();
    if (!k) return null;
    if (alias.has(k) && closers.has(alias.get(k))) return alias.get(k);
    if (closers.has(k)) return k;
    const hit = byFirst.get(firstOf(k));
    return hit && hit.length === 1 ? hit[0] : null;
  };

  const enrollments = [], closedByNames = new Set();
  for (const r of revenue) {
    if (!r.date || r.date < from || r.date > to) continue;
    const k = r.notTagged ? null : matchKey(r.closedBy);
    if (other ? k !== null : k !== want) continue;
    closedByNames.add(r.notTagged ? "Not tagged" : r.closedBy);
    enrollments.push({
      date: r.date, sNo: r.sNo || "", student: r.raw?.["First Name"] || "", email: r.raw?.Email || "", phone: r.raw?.Phone || "", program: r.program,
      pymtStatus: r.pymtStatus || "", closedBy: r.notTagged ? "(blank)" : r.closedBy, programFee: r2(Number(r.programFee) || 0), received: r2(Number(r.amountReceived) || 0), due: r2(Number(r.amountDue) || 0),
    });
  }
  enrollments.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));

  const mine = [];
  if (!other) {
    for (const l of leads) {
      const d = inWindow(l);
      if (!d || String(l.assignedTo).trim().toLowerCase() !== want) continue;
      const done = (l.fus || []).filter((f) => f.actual), picked = done.some((f) => f.status && !miss.has(String(f.status).toLowerCase()));
      const last = [...done].sort((a, b) => new Date(b.actual) - new Date(a.actual))[0];
      mine.push({ date: d, name: l.name || "", phone: l.phone || "", connected: picked, calls: done.length, lastStatus: last?.status || "", workshop: l.workshop || "" });
    }
    mine.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  }
  const totals = enrollments.reduce((s, e) => ({ converted: s.converted + 1, received: s.received + e.received, fee: s.fee + e.programFee, due: s.due + e.due }), { converted: 0, received: 0, fee: 0, due: 0 });
  return {
    name: other ? "Not matched to a closer" : closers.get(want)?.name || String(name || ""), other, mode: month ? "month" : "week", from, to,
    summary: { assigned: mine.length, reached: mine.filter((x) => x.connected).length, converted: totals.converted, received: r2(totals.received), fee: r2(totals.fee), due: r2(totals.due) },
    enrollments, leads: mine, closedByNames: [...closedByNames].sort(),
  };
}
