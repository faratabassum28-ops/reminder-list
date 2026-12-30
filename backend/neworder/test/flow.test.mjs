import test from "node:test";
import assert from "node:assert/strict";
import { addWorkdays, officeHoursLater, dueFor, thursday } from "../rules.js";
import { startRecord, logStep } from "../engine.js";
import { PIPELINES } from "../pipelines.js";

const ist = (s) => new Date(`${s}+05:30`);
const same = (a, b) => assert.equal(a.toISOString(), ist(b).toISOString());

test("working days skip Sundays and holidays; n=0 keeps the day", () => {
  same(addWorkdays(ist("2026-12-26T11:00:00"), 1), "2026-12-28T11:00:00"); // Sat -> Mon
  same(addWorkdays(ist("2026-12-24T11:00:00"), 1, new Set(["2026-12-25"])), "2026-12-26T11:00:00");
  same(addWorkdays(ist("2026-12-27T11:00:00"), 0), "2026-12-27T11:00:00");
});

test("office hours and Thursday rules", () => {
  same(officeHoursLater(ist("2026-12-29T11:00:00"), 3), "2026-12-29T14:00:00");
  same(officeHoursLater(ist("2026-12-29T17:00:00"), 3), "2026-12-30T12:00:00");
  same(officeHoursLater(ist("2026-12-29T05:00:00"), 3), "2026-12-29T10:00:00");
  same(thursday(ist("2026-12-29T09:00:00")), "2026-12-31T09:00:00");
  same(thursday(ist("2026-12-31T09:00:00"), true), "2027-01-07T09:00:00");
  same(dueFor({ type: "anchorAt", hour: 12 }, { ts: ist("2026-12-01T09:00:00"), anchor: ist("2027-01-08T00:00:00") }), "2027-01-08T12:00:00");
});

test("onboarding: call again, then complete jumps to access, then payment", () => {
  const ts = ist("2026-10-05T11:00:00");
  let r = startRecord("onboarding", { ts });
  same(r.due, "2026-10-06T11:00:00");
  r = logStep(r, { stepKey: "s1", status: "Call Again", next: ist("2026-10-07T19:00:00"), at: ist("2026-10-06T12:00:00"), checks: ["Confirm Payment", "Nope"] });
  assert.equal(r.step, "s2"); same(r.due, "2026-10-07T19:00:00"); assert.deepEqual(r.checks, ["Confirm Payment"]);
  r = logStep(r, { stepKey: "s2", status: "Complete", at: ist("2026-10-07T19:30:00") });
  assert.equal(r.step, "access"); same(r.due, "2026-10-10T11:00:00");
  r = logStep(r, { stepKey: "access", at: ist("2026-10-09T10:00:00") });
  assert.equal(r.step, "payment");
  r = logStep(r, { stepKey: "payment", at: ist("2026-10-20T10:00:00") });
  assert.equal(r.state, "done");
});

test("onboarding: the fifth call stays open on Call Again and closes on Failed", () => {
  let r = startRecord("onboarding", { ts: ist("2026-10-05T11:00:00") });
  for (let i = 1; i <= 4; i++) r = logStep(r, { status: "Call Again", at: ist(`2026-10-0${5 + i}T12:00:00`) });
  r = logStep(r, { status: "Call Again", at: ist("2026-10-12T12:00:00") });
  assert.equal(r.step, "s5"); assert.equal(r.state, "open");
  assert.equal(logStep(r, { status: "Failed", at: ist("2026-10-13T12:00:00") }).state, "failed");
});

test("due payment: timings, Paid creates a verification, last step moves on", () => {
  let r = startRecord("due", { ts: ist("2026-12-28T11:00:00") });
  same(r.due, "2026-12-28T14:00:00");
  r = logStep(r, { status: "Call Again", at: ist("2026-12-28T14:10:00") });
  same(r.due, "2026-12-28T18:00:00");
  r = logStep(r, { status: "Call Again", at: ist("2026-12-28T18:05:00") });
  same(r.due, "2026-12-29T12:00:00");
  const paid = logStep(r, { status: "Paid", at: ist("2026-12-29T12:05:00") });
  assert.equal(paid.state, "done"); assert.equal(paid.spawn, "verify");
  for (let i = 0; i < 8; i++) r = logStep(r, { status: "Call Again", at: ist("2026-12-30T12:00:00") });
  assert.equal(r.step, "move");
  const moved = logStep(r, { at: ist("2026-12-30T13:00:00") });
  assert.equal(moved.state, "moved"); assert.equal(moved.moveTo, "old");
});

test("guards: wrong status, stale step, closed record, past follow-up", () => {
  const r = startRecord("iaf", { ts: ist("2026-10-05T11:00:00") });
  assert.throws(() => logStep(r, { status: "Paid" }), /Choose a status/);
  assert.throws(() => logStep(r, { stepKey: "s2", status: "Complete" }), /already logged/);
  assert.throws(() => logStep({ ...r, state: "done" }, { status: "Complete" }), /closed/);
  assert.throws(() => logStep(r, { status: "Call Again", next: ist("2020-01-01T10:00:00") }), /future/);
});

test("every step of every workflow can be reached and closed", () => {
  for (const p of PIPELINES) {
    let r = startRecord(p.id, { ts: ist("2026-10-05T11:00:00"), anchor: ist("2026-10-08T00:00:00") });
    for (let n = 0; r.state === "open" && n < 40; n++) {
      const s = p.steps.find((x) => x.key === r.step);
      const status = n > 6 && s.kind === "call" ? s.statuses.at(-1) === "Failed" ? (s.statuses.includes("Complete") ? "Complete" : "Paid") : "Complete" : "Call Again";
      r = logStep(r, { status, at: new Date(+ist("2026-10-06T11:00:00") + n * 864e5) });
      assert.ok(r.state !== "open" || r.due instanceof Date, `${p.id} ${r.step} has a due date`);
    }
    assert.notEqual(r.state, "open", p.id);
  }
});
