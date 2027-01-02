import test from "node:test";
import assert from "node:assert/strict";
import { recordsFromTab, attachResponses, archiveRows } from "../history.js";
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

test("a blank step does not hide the later ones", () => {
  const [r] = recordsFromTab(p, tab([[...person("2026-10-05T11:00:00"), "", d("2026-10-06T11:00:00"), "", false, "", "", d("2026-10-08T11:00:00"), "Complete", ""]]));
  assert.equal(r.step, "access"); assert.equal(r.log.length, 2); assert.equal(r.log[0].status, "No status in sheet");
});

test("two rows with the same time and phone are both kept", () => {
  const rs = recordsFromTab(p, tab([person("2026-10-05T11:00:00"), person("2026-10-05T11:00:00")]));
  assert.notEqual(rs[0].dedupeKey, rs[1].dedupeKey);
});

test("a call response joins the person's history with its note", () => {
  const records = recordsFromTab(p, tab([person("2026-10-05T11:00:00")]));
  const [rep] = attachResponses(records, { "Resp Onboarding": [
    ["Email address", "Email", "Timestamp", "Onboarding Step", "Onboarding Status", "Program", "Notes"],
    ["caller@x.com", "t@x.com", d("2026-10-06T10:00:00"), "Step 1", "Call Again", "Tarot", "busy"],
    ["caller@x.com", "other@x.com", d("2026-10-06T10:00:00"), "Step 1", "Call Again", "Tarot", ""],
  ] });
  assert.equal(rep.matched, 1); assert.deepEqual(rep.unmatched, [3]);
  assert.equal(records[0].log[0].note, "busy");
});

test("the archive keeps every non-empty row", () => {
  const rows = archiveRows({ Any: [["a@x.com", 9000000001], ["", false], ["x"]] });
  assert.deepEqual(rows.map((r) => r.row), [1, 3]); assert.deepEqual(rows[0].phones, ["9000000001"]);
});
