import test from "node:test";
import assert from "node:assert/strict";
import { missedMoves } from "../utils/leadService.js";

const day = (d, h = 11) => new Date(`2026-12-${d}T${String(h).padStart(2, "0")}:00:00+05:30`);
test("only that caller's unmade calls of that day move", () => {
  const lead = {
    assignedTo: "Bhumika", d1Assigned: "Other",
    fus: [{ planned: day(27), actual: null }, { planned: day(28), fixed: true }, { planned: day(28), actual: day(28) }, { planned: day(29) }],
    d1Fus: [{ planned: day(28) }],
  };
  const $set = missedMoves(lead, "bhumika", day(28), day(29));
  assert.deepEqual(Object.keys($set).sort(), ["fus.1.fixed", "fus.1.planned"]);
  assert.equal($set["fus.1.planned"].toISOString(), "2026-12-29T13:00:00.000Z");
});
