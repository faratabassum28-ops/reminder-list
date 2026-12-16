// Team Hub numbers, with the database stubbed out (no MongoDB needed).
import test from "node:test";
import assert from "node:assert/strict";
import { Lead, LeadActivity, LeadConfig } from "../models/Lead.js";
import { Team } from "../team.js";
import { teamHub } from "../utils/leadService.js";

const IST = 330 * 60000;
const ymd = (d) => new Date(+d + IST).toISOString().slice(0, 10);
const istAt = (day, hh, mm = 0) => new Date(`${day}T${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:00+05:30`);
const addDays = (s, n) => new Date(Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10) + n)).toISOString().slice(0, 10);

const today = ymd(new Date()), D = addDays(today, -3), D0 = addDays(D, -1); // D = a past day, D0 = the day before it
const stub = ({ assigned, tasks, acts }) => {
  LeadConfig.findById = () => ({ lean: async () => ({ v: { workStart: "09:30", workEnd: "19:00", skipSunday: false, plan: [{ days: 0, time: "06:00" }, { days: 1, time: "06:00" }] } }) });
  Team.active = async () => [{ name: "Dolly", role: "caller" }, { name: "Meera", role: "caller" }, { name: "Boss", role: "admin" }];
  Lead.find = (filter, proj = "") => ({ lean: async () => (String(proj).includes("fus") ? tasks : assigned) });
  LeadActivity.find = () => ({ lean: async () => acts });
};

test("team hub: per-day numbers, previous-period totals and on-time judged against working hours", async () => {
  stub({
    assigned: [{ assignedTo: "Dolly", assignedAt: istAt(D, 11) }, { assignedTo: "Dolly", assignedAt: istAt(D, 12) }, { assignedTo: "Meera", assignedAt: istAt(D0, 12) }],
    // planned 06:03 (lead arrived before the day opened) but called at 09:20 -> ON TIME; second one called at 15:00 -> late; third never called -> missed
    tasks: [
      { assignedTo: "Dolly", fus: [{ planned: istAt(D, 6, 3), actual: istAt(D, 9, 20), status: "DNP" }, { planned: istAt(addDays(D, 1), 6) }] },
      { assignedTo: "Dolly", fus: [{ planned: istAt(D, 6, 3), actual: istAt(D, 15, 0), status: "Call Later" }] },
      { assignedTo: "Meera", fus: [{ planned: istAt(D, 6, 3) }] },
    ],
    acts: [
      { caller: "Dolly", status: "DNP", at: istAt(D, 9, 20) }, { caller: "Dolly", status: "Already enrolled", at: istAt(D, 16) },
      { caller: "Meera", status: "DNP", at: istAt(D0, 11) },
    ],
  });
  const r = await teamHub(D, D, "day");
  assert.equal(r.gran, "day"); assert.equal(r.buckets.length, 1);
  const dolly = r.rows.find((x) => x.name === "Dolly"), meera = r.rows.find((x) => x.name === "Meera");
  assert.equal(dolly.total.assigned, 2); assert.equal(dolly.total.calls, 2); assert.equal(dolly.total.enrolled, 1);
  assert.equal(dolly.total.onTime, 1, "09:20 for a call due at 09:30 is on time"); assert.equal(dolly.total.late, 1);
  assert.equal(meera.total.missed, 1); assert.equal(meera.prev.assigned, 1); assert.equal(meera.prev.calls, 1);
  assert.equal(dolly.series[0].onTimePct, 50);
  assert.equal(r.team.total.calls, 2); assert.equal(r.team.prev.calls, 1);
  assert.equal(r.rows.some((x) => x.name === "Boss"), false, "an admin with no work is not listed");
});

test("team hub weekly view returns whole Tuesday → Monday weeks", async () => {
  stub({ assigned: [], tasks: [], acts: [{ caller: "Dolly", status: "DNP", at: istAt(D, 11) }] });
  const r = await teamHub(D, D, "week");
  assert.equal(r.gran, "week");
  assert.equal(new Date(r.from + "T00:00:00Z").getUTCDay(), 2, "starts on a Tuesday");
  assert.equal(new Date(r.to + "T00:00:00Z").getUTCDay(), 1, "ends on a Monday");
  assert.equal(r.buckets.length, 1);
  assert.equal(r.rows.find((x) => x.name === "Dolly").total.calls, 1);
});
