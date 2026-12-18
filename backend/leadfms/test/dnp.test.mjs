import assert from "node:assert/strict";
import { dnpFix, DEF } from "../utils/leadService.js";

let n = 0; const t = (name, fn) => Promise.resolve().then(fn).then(() => { n++; console.log("  ✓", name); }, (e) => { console.log("  ✗", name, "\n   ", e.message); process.exitCode = 1; });

console.log("DNP follow-ups (FU2 / FU3 must stay open)");
{
  const cfg = { ...DEF, closeStatuses: ["Not interested", "Wrong number"] }, now = new Date("2026-12-18T10:00:00+05:30"), old = new Date("2026-12-10T12:00:00+05:30");
  const lead = (fus) => ({ fus });
  const dnp1 = (extra = {}) => lead([{ planned: old, actual: old, status: "DNP", ...extra }, { planned: old, skipped: true }, { planned: old, skipped: true }]);
  await t("FU1 = DNP, FU2 + FU3 closed -> both re-opened and planned from now, a day apart", () => {
    const $set = dnpFix(dnp1(), "fus", cfg, now, (f) => f.skipped);
    assert.equal($set["fus.1.skipped"], false); assert.equal($set["fus.2.skipped"], false);
    const a = new Date($set["fus.1.planned"]), b = new Date($set["fus.2.planned"]);
    assert.ok(a >= now, "FU2 is not in the past"); assert.ok(b > a, "FU3 comes after FU2"); assert.ok(b - a <= 2 * 864e5);
  });
  await t("same-day schedule (FU1 14:00 / FU2 16:00 / FU3 18:00, day 0): FU2 and FU3 come back the same day", () => {
    const c = { ...cfg, plan: [{ days: 0, time: "14:00" }, { days: 0, time: "16:00" }, { days: 0, time: "18:00" }] };
    const $set = dnpFix(dnp1(), "fus", c, new Date("2026-12-18T10:00:00+05:30"), (f) => f.skipped);
    assert.equal(new Date($set["fus.1.planned"]).toISOString(), new Date("2026-12-18T16:00:00+05:30").toISOString());
    assert.equal(new Date($set["fus.2.planned"]).toISOString(), new Date("2026-12-18T18:00:00+05:30").toISOString());
  });
  await t("after the last slot of the day -> FU2 / FU3 are next day, still in order", () => {
    const c = { ...cfg, plan: [{ days: 0, time: "14:00" }, { days: 0, time: "16:00" }, { days: 0, time: "18:00" }] };
    const $set = dnpFix(dnp1(), "fus", c, new Date("2026-12-18T17:00:00+05:30"), (f) => f.skipped);
    const a = new Date($set["fus.1.planned"]), b = new Date($set["fus.2.planned"]);
    assert.equal(a.toISOString(), new Date("2026-12-19T16:00:00+05:30").toISOString()); assert.ok(b > a);
  });
  await t("FU1 = Connected -> nothing re-opened (the lead was reached)", () => assert.equal(dnpFix(lead([{ actual: old, status: "Connected" }, { skipped: true, planned: old }]), "fus", cfg, now, (f) => f.skipped), null));
  await t("FU1 = Not interested -> stays closed", () => assert.equal(dnpFix(lead([{ actual: old, status: "Not interested" }, { skipped: true, planned: old }]), "fus", cfg, now, (f) => f.skipped), null));
  await t("DNP then Connected on FU2 -> FU3 stays closed", () => assert.equal(dnpFix(lead([{ actual: old, status: "DNP" }, { actual: new Date(+old + 864e5), status: "Connected" }, { skipped: true, planned: old }]), "fus", cfg, now, (f) => f.skipped), null));
  await t("FU1 DNP, FU2 DNP, FU3 closed -> only FU3 re-opens", () => {
    const $set = dnpFix(lead([{ actual: old, status: "DNP" }, { actual: new Date(+old + 864e5), status: "DNP" }, { skipped: true, planned: old }]), "fus", cfg, now, (f) => f.skipped);
    assert.deepEqual(Object.keys($set).sort(), ["fus.2.dueBy", "fus.2.planned", "fus.2.skipped"]);
  });
  await t("a lead with no call yet, or with every step open, is left alone", () => {
    assert.equal(dnpFix(lead([{ planned: old, skipped: true }]), "fus", cfg, now, (f) => f.skipped), null);
    assert.equal(dnpFix(lead([{ actual: old, status: "DNP" }, { planned: old }, { planned: old }]), "fus", cfg, now, (f) => f.skipped), null);
  });
  await t("Fresh start picker: stale pending steps of a DNP lead are re-planned, not closed", () => {
    const l = lead([{ planned: old, actual: old, status: "DNP" }, { planned: old }, { planned: old }]), sod = new Date("2026-12-18T00:00:00+05:30");
    const $set = dnpFix(l, "fus", cfg, now, (f) => !f.skipped && new Date(f.planned) < sod);
    assert.equal($set["fus.1.skipped"], false); assert.ok(new Date($set["fus.1.planned"]) >= now);
  });
  await t("steps beyond the Settings plan are never re-opened", () => assert.equal(dnpFix(lead([{ actual: old, status: "DNP" }, { skipped: true, planned: old }, { skipped: true, planned: old }, { skipped: true, planned: old }]), "fus", { ...cfg, plan: cfg.plan.slice(0, 1) }, now, (f) => f.skipped), null));
}
console.log(`\n${n} checks run`);
process.exit(process.exitCode || 0);
