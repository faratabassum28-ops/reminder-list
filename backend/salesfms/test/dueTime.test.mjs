// "Why is it overdue when the call was made on time?" — a call is due when it is planned INSIDE working hours.
import test from "node:test";
import assert from "node:assert/strict";
import { adj, dueAt, hoursOf, planNew } from "../utils/leadService.js";

const cfg = { workStart: "10:00", workEnd: "19:00", skipSunday: true };
// IST helper: "2026-12-12 06:03" India time -> a real instant
const ist = (s) => new Date(s.replace(" ", "T") + ":00+05:30");
const show = (d) => new Date(+d + 330 * 60000).toISOString().slice(0, 16).replace("T", " ");

test("a lead that arrives at 06:03 is due when the day opens (10:00), so a call at 09:53 / 10:02 is on time", () => {
  const f = { planned: ist("2026-12-12 06:03") };
  assert.equal(show(dueAt(f, cfg)), "2026-12-12 10:00");
  assert.ok(ist("2026-12-12 09:53") <= +dueAt(f, cfg) + 30 * 60000); // on time (before due)
  assert.ok(ist("2026-12-12 10:24") <= +dueAt(f, cfg) + 30 * 60000); // within the 30 min grace
});

test("after closing time the call is due next morning; Sunday is skipped", () => {
  assert.equal(show(adj(ist("2026-12-12 19:40"), cfg)), "2026-12-14 10:00"); // Saturday evening -> Sunday skipped -> Monday
  assert.equal(show(adj(ist("2026-12-14 20:00"), cfg)), "2026-12-15 10:00");
});

test("a time the caller chose (Call Later) is never moved", () => {
  const f = { planned: ist("2026-12-12 08:30"), fixed: true };
  assert.equal(show(dueAt(f, cfg)), "2026-12-12 08:30");
});

test("a broken window (10:00 to 07:00 — 7 AM typed instead of 7 PM) falls back to 10:00-19:00 instead of pushing every call to tomorrow", () => {
  assert.deepEqual(hoursOf({ workStart: "10:00", workEnd: "07:00" }), { workStart: "10:00", workEnd: "19:00" });
  const bad = { workStart: "10:00", workEnd: "07:00", skipSunday: true };
  assert.equal(show(adj(ist("2026-12-15 12:59"), bad)), "2026-12-15 12:59"); // used to jump to the next day
});

test("planNew: FU1 of a lead that just arrived is planned now, later steps inside working hours", () => {
  const now = ist("2026-12-15 06:03");
  const p = planNew(now, { ...cfg, plan: [{ days: 0, time: "06:00" }, { days: 1, time: "06:00" }] }, now);
  assert.equal(+p[0].planned, +now);
  assert.equal(show(p[1].planned), "2026-12-16 10:00");
});
