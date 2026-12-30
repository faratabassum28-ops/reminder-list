import test from "node:test";
import assert from "node:assert/strict";
import { recordsFromTab } from "../history.js";
import { pipeline } from "../pipelines.js";

const d = (s) => ({ d: Date.parse(`${s}+05:30`) });
const p = pipeline("onboarding");

function tab(dataRows) {
  const head = ["Timestamp", "Order ID", "Name", "Email", "Phone", "Program", "Booking Amount", "Notes"];
  const block = (extra) => ["Planned", "Actual", ...extra];
  const header = [...head, ...block(["Onbaording Status", "Confirm Payment", "Next Planned FollowUp"]),
    ...[2, 3, 4, 5].flatMap(() => block(["Status", "Next Planned FollowUp"])), ...block(["Status", "Access Given"]), ...block([" "])];
  return [[], header, ...dataRows];
}
const person = (ts) => [d(ts), "NO-0", "Test Person", "T@x.com", 9000000001, "Tarot", 11999, ""];

test("an untouched row stays on step 1", () => {
  const [r] = recordsFromTab(p, tab([[...person("2026-10-05T11:00:00"), d("2026-10-07T11:00:00"), d("2026-10-07T11:00:00"), "", false, ""]]));
  assert.equal(r.step, "s1"); assert.equal(r.state, "open"); assert.equal(r.email, "t@x.com");
  assert.equal(r.due.getTime(), d("2026-10-07T11:00:00").d);
});

test("a logged call moves to step 2 with the follow-up date and ticks", () => {
  const [r] = recordsFromTab(p, tab([[...person("2026-10-05T11:00:00"), d("2026-10-06T11:00:00"), d("2026-10-06T12:00:00"), "Call Again", true, d("2026-10-09T18:00:00")]]));
  assert.equal(r.step, "s2"); assert.equal(r.due.getTime(), d("2026-10-09T18:00:00").d);
  assert.deepEqual(r.checks, ["Confirm Payment"]); assert.equal(r.log.length, 1);
});

test("a tab with the wrong number of steps is refused", () => {
  assert.throws(() => recordsFromTab(p, [["Timestamp", "Planned"]]), /expected 7/);
});
