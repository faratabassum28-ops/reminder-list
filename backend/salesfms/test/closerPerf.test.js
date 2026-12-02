import test from "node:test";
import assert from "node:assert/strict";
import { closerPerformance, weekStart, addDays } from "../utils/closerPerf.js";

// 2026-12-02 is a Wednesday. Weeks run Tuesday -> Monday.
test("week starts on Tuesday and ends on Monday", () => {
  assert.equal(weekStart("2026-12-01"), "2026-12-01"); // Tuesday
  assert.equal(weekStart("2026-12-02"), "2026-12-01"); // Wednesday
  assert.equal(weekStart("2026-12-07"), "2026-12-01"); // Monday = last day of the week that began Tuesday 1 Dec
  assert.equal(weekStart("2026-12-08"), "2026-12-08"); // next Tuesday
  assert.equal(addDays("2026-12-01", 6), "2026-12-07");
});

const at = (ymd, hh = 10) => new Date(`${ymd}T${String(hh).padStart(2, "0")}:00:00+05:30`);
const people = [{ name: "Dolly" }, { name: "Meera" }, { name: "Boss", admin: true }];
const base = { today: "2026-12-02", notReached: ["DNP", "Out of service", "Invalid", "Wrong number"] };

test("assigned, connected (reached), converted and money per closer and per day", () => {
  const leads = [
    { assignedTo: "Dolly", assignedAt: at("2026-12-01"), fus: [{ actual: at("2026-12-01"), status: "Call Later" }] },     // reached
    { assignedTo: "Dolly", assignedAt: at("2026-12-01"), fus: [{ actual: at("2026-12-01"), status: "DNP" }] },            // not reached
    { assignedTo: "Dolly", assignedAt: at("2026-12-02"), fus: [{}, {}] },                                                  // not called
    { assignedTo: "Meera", assignedAt: at("2026-11-30"), fus: [] },                                                         // Monday of the PREVIOUS week
    { assignedTo: "Meera", assignedAt: at("2026-12-07", 23), fus: [{ actual: at("2026-12-07"), status: "Already enrolled" }] }, // Monday night = still this week
  ];
  const revenue = [
    { date: "2026-12-01", closedBy: "Dolly", programFee: 30000, amountReceived: 10000 },
    { date: "2026-12-02", closedBy: "dolly", programFee: 20000, amountReceived: 20000 },
    { date: "2026-12-02", closedBy: "Meera K", programFee: 5000, amountReceived: 5000 },   // first name matches only one person
    { date: "2026-12-02", closedBy: "Not Tagged", notTagged: true, programFee: 7000, amountReceived: 1000 },
    { date: "2026-11-30", closedBy: "Dolly", programFee: 1, amountReceived: 1 },          // previous week
  ];
  const r = closerPerformance({ ...base, leads, people, revenue, week: "2026-12-04" });
  assert.equal(r.from, "2026-12-01"); assert.equal(r.to, "2026-12-07"); assert.equal(r.days.length, 7);
  const d = r.rows.find((x) => x.name === "Dolly"), m = r.rows.find((x) => x.name === "Meera");
  assert.equal(d.assigned, 3); assert.equal(d.reached, 1); assert.equal(d.reachedPct, 33);
  assert.equal(d.converted, 2); assert.equal(d.received, 30000); assert.equal(d.fee, 50000);
  assert.equal(d.perDay[0].assigned, 2); assert.equal(d.perDay[0].received, 10000); assert.equal(d.perDay[1].received, 20000);
  assert.equal(m.assigned, 1); assert.equal(m.reached, 1); assert.equal(m.converted, 1); assert.equal(m.received, 5000);
  assert.equal(r.rows.some((x) => x.name === "Boss"), false, "an admin with no work is not listed");
  assert.equal(r.other.converted, 1); assert.equal(r.other.received, 1000); assert.deepEqual(r.other.names, ["Not tagged"]);
  // team = everyone + the untagged enrollment
  assert.equal(r.team.converted, 4); assert.equal(r.team.received, 36000); assert.equal(r.team.assigned, 4);
  // history: last column is the shown week, the one before it holds the Monday 30 Nov items
  assert.equal(r.team.history.at(-1).received, 36000); assert.equal(r.team.history.at(-2).assigned, 1); assert.equal(r.team.history.at(-2).received, 1);
  assert.equal(r.rows[0].name, "Dolly", "sorted by money received");
});

test("navigation: no future weeks; first-name match is skipped when two people share it", () => {
  const r = closerPerformance({ ...base, week: "2027-03-01" });
  assert.equal(r.from, "2026-12-01"); assert.equal(r.nextWeek, null); assert.equal(r.isCurrent, true); assert.equal(r.prevWeek, "2026-11-24");
  const two = closerPerformance({ ...base, people: [{ name: "Priya A" }, { name: "Priya B" }], revenue: [{ date: "2026-12-02", closedBy: "Priya", amountReceived: 100, programFee: 100 }] });
  assert.equal(two.rows.every((x) => x.converted === 0), true); assert.equal(two.other.converted, 1);
  const past = closerPerformance({ ...base, week: "2026-11-25" });
  assert.equal(past.from, "2026-11-24"); assert.equal(past.nextWeek, "2026-12-01"); assert.equal(past.isCurrent, false);
});

test("monthly mode: calendar month, every day listed, last months in history, no future months", () => {
  const leads = [
    { assignedTo: "Dolly", assignedAt: at("2026-12-01"), fus: [{ actual: at("2026-12-01"), status: "Call Later" }] },
    { assignedTo: "Dolly", assignedAt: at("2026-11-30"), fus: [] },   // November
    { assignedTo: "Dolly", assignedAt: at("2026-10-15"), fus: [] },   // October
  ];
  const revenue = [
    { date: "2026-12-02", closedBy: "Dolly", programFee: 20000, amountReceived: 15000 },
    { date: "2026-11-10", closedBy: "Dolly", programFee: 10000, amountReceived: 10000 },
  ];
  const r = closerPerformance({ ...base, mode: "month", leads, people, revenue });
  assert.equal(r.mode, "month"); assert.equal(r.from, "2026-12-01"); assert.equal(r.to, "2026-12-31"); assert.equal(r.days.length, 31);
  assert.equal(r.isCurrent, true); assert.equal(r.nextWeek, null); assert.equal(r.prevWeek, "2026-11-01");
  const d = r.rows.find((x) => x.name === "Dolly");
  assert.equal(d.assigned, 1); assert.equal(d.reached, 1); assert.equal(d.converted, 1); assert.equal(d.received, 15000);
  assert.equal(d.perDay.length, 31); assert.equal(d.perDay[1].received, 15000);
  assert.deepEqual(r.periodStarts, ["2026-07-01", "2026-08-01", "2026-09-01", "2026-10-01", "2026-11-01", "2026-12-01"]);
  assert.equal(r.periodEnds.at(-2), "2026-11-30");
  assert.equal(d.history.at(-2).assigned, 1); assert.equal(d.history.at(-2).received, 10000); assert.equal(d.history.at(-3).assigned, 1);
  // looking at November: next month is December, 30 days, no future navigation beyond the current month
  const nov = closerPerformance({ ...base, mode: "month", leads, people, revenue, week: "2026-11-20" });
  assert.equal(nov.from, "2026-11-01"); assert.equal(nov.to, "2026-11-30"); assert.equal(nov.days.length, 30);
  assert.equal(nov.nextWeek, "2026-12-01"); assert.equal(nov.isCurrent, false); assert.equal(nov.rows.find((x) => x.name === "Dolly").received, 10000);
  assert.equal(closerPerformance({ ...base, mode: "month", week: "2027-05-05" }).from, "2026-12-01");
  // weekly behaviour is unchanged
  assert.equal(closerPerformance({ ...base, leads, people, revenue }).mode, "week");
});
