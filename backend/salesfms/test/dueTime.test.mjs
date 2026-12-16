// "Why is it overdue when the call was made on time?" — a call is due when it is planned INSIDE working hours.
import test from "node:test";
import assert from "node:assert/strict";
import { adj, dueAt, hoursOf, planNew, isOverdue } from "../utils/leadService.js";

const cfg = { workStart: "09:30", workEnd: "19:00", skipSunday: true };
// IST helper: "2026-12-12 06:03" India time -> a real instant
const ist = (s) => new Date(s.replace(" ", "T") + ":00+05:30");
const show = (d) => new Date(+d + 330 * 60000).toISOString().slice(0, 16).replace("T", " ");

test("a lead that arrives at 06:03 is due when the day opens (09:30), so a call at 09:20 / 09:42 is on time", () => {
  const f = { planned: ist("2026-12-12 06:03") };
  assert.equal(show(dueAt(f, cfg)), "2026-12-12 09:30");
  assert.ok(ist("2026-12-12 09:20") <= +dueAt(f, cfg) + 30 * 60000); // on time (before due)
  assert.ok(ist("2026-12-12 09:54") <= +dueAt(f, cfg) + 30 * 60000); // within the 30 min grace
});

test("after closing time the call is due next morning; Sunday is skipped", () => {
  assert.equal(show(adj(ist("2026-12-12 19:40"), cfg)), "2026-12-14 09:30"); // Saturday evening -> Sunday skipped -> Monday
  assert.equal(show(adj(ist("2026-12-14 20:00"), cfg)), "2026-12-15 09:30");
});

test("a time the caller chose (Call Later) is never moved", () => {
  const f = { planned: ist("2026-12-12 08:30"), fixed: true };
  assert.equal(show(dueAt(f, cfg)), "2026-12-12 08:30");
});

test("a broken window (09:30 to 07:00 — 7 AM typed instead of 19:00) falls back to 09:30-19:00 instead of pushing every call to tomorrow", () => {
  assert.deepEqual(hoursOf({ workStart: "09:30", workEnd: "07:00" }), { workStart: "09:30", workEnd: "19:00" });
  const bad = { workStart: "09:30", workEnd: "07:00", skipSunday: true };
  assert.equal(show(adj(ist("2026-12-15 12:59"), bad)), "2026-12-15 12:59"); // used to jump to the next day
});

test("planNew: FU1 of a lead that just arrived is planned now, later steps inside working hours", () => {
  const now = ist("2026-12-15 06:03");
  const p = planNew(now, { ...cfg, plan: [{ days: 0, time: "06:00" }, { days: 1, time: "06:00" }] }, now);
  assert.equal(+p[0].planned, +now);
  assert.equal(show(p[1].planned), "2026-12-16 09:30");
});

test("overdue only AFTER the due time (inside 09:30-19:00) + 30 min grace — never before its time", () => {
  const f = { planned: ist("2026-12-15 16:00") };
  assert.equal(isOverdue(f, cfg, ist("2026-12-15 15:00")), false); // not time yet
  assert.equal(isOverdue(f, cfg, ist("2026-12-15 16:29")), false); // inside the grace
  assert.equal(isOverdue(f, cfg, ist("2026-12-15 16:31")), true);
  assert.equal(isOverdue(f, cfg, ist("2026-12-15 19:05")), true);  // working day over and still not done
  const early = { planned: ist("2026-12-15 06:03") }; // arrived before the day opened: due 09:30
  assert.equal(isOverdue(early, cfg, ist("2026-12-15 07:00")), false);
  assert.equal(isOverdue(early, cfg, ist("2026-12-15 09:45")), false);
  assert.equal(isOverdue(early, cfg, ist("2026-12-15 10:05")), true);
  assert.equal(isOverdue({ ...f, actual: ist("2026-12-15 16:10") }, cfg, ist("2026-12-16 12:00")), false); // done
});
