// The workflows of the "New Order FMS" sheet, one entry per tab. To change a step, a checklist or a timing, change it here only.
const ONBOARD_CHECKS = ["Welcome To Community", "Invite To TMR", "Update on Friday ICC", "Membership Access Shared on WA", "Due Payment Reminder"];
const FIRST_CHECKS = ["Confirm Payment", "Add Tags (AiSensy)", ...ONBOARD_CHECKS, "IAF"];
const next1 = { type: "workdays", n: 1 };

// kind: "call" (status + optional next follow-up date), "verify" (mark done), "handoff" (move to another workflow)
function onboarding(id, name, sheetTab) {
  const call = (n) => ({ key: `s${n}`, name: n === 1 ? "Onboarding + due payment: 1st follow-up" : `Follow-up call ${n}`, kind: "call", statuses: ["Call Again", "Complete", "Failed"],
    checks: n === 1 ? FIRST_CHECKS : ONBOARD_CHECKS, due: n === 1 ? { type: "workdays", n: 1, from: "ts" } : next1 });
  return {
    id, name, sheetTab, prefix: id === "super" ? "SNO" : "NO",
    success: ["Complete"], jumpOnSuccess: "access",
    steps: [call(1), call(2), call(3), call(4), call(5),
      { key: "access", name: "Verify onboarding & access", kind: "verify", checks: ["Access Given"], due: { type: "workdays", n: 5, from: "ts" }, onlyByJump: true },
      { key: "payment", name: "Verify payment in bank", kind: "verify", checks: [], due: { type: "workdays", n: 15, from: "prevDue" } }],
  };
}

// Call, then check the payment, repeated; the last step moves the person to the next workflow.
function recovery({ id, name, sheetTab, prefix, first, check, call, rounds, moveTo, verb = "Due payment call" }) {
  const steps = [];
  for (let r = 1; r <= rounds; r++) {
    steps.push({ key: `c${r}`, name: `${verb} ${r} (x 2) + payment link`, kind: "call", statuses: ["Call Again", "Paid", "Failed"], due: r === 1 ? first : call });
    steps.push({ key: `k${r}`, name: `Check payment ${r}, fill balance form, check access`, kind: "call", statuses: ["Call Again", "Paid", "Failed"], due: check });
  }
  if (moveTo) steps.push({ key: "move", name: "Move to the next workflow", kind: "handoff", moveTo, due: { type: "officeHours", hours: 1 } });
  return { id, name, sheetTab, prefix, success: ["Paid", "Complete"], onSuccess: "verify", steps };
}

function referral({ id, name, sheetTab, prefix, days, verb }) {
  const call = (n) => ({ key: `s${n}`, name: `${verb} ${n} (x 2)`, kind: "call", statuses: ["Call Again", "Complete", "Failed"], due: n === 1 ? { type: "workdays", n: days, from: "ts" } : next1 });
  return {
    id, name, sheetTab, prefix, success: ["Complete"], jumpOnSuccess: "check",
    steps: [call(1), call(2), call(3), call(4), call(5),
      { key: "check", name: "Check payment, fill balance form, check access", kind: "call", statuses: ["Call Again", "Paid", "Complete", "Failed"], due: next1 },
      { key: "move", name: "Move to Old Payment", kind: "handoff", moveTo: "old", due: { type: "officeHours", hours: 1 } }],
  };
}

export const PIPELINES = [
  onboarding("onboarding", "Onboarding", "OnboardingFMS2.0"),
  recovery({ id: "due", name: "Due Payment", sheetTab: "Due_Payment_Reminder2.0", prefix: "DPR", rounds: 5, moveTo: "old",
    first: { type: "officeHours", hours: 3, from: "ts" }, check: { type: "dayAt", n: 0, hour: 18 }, call: { type: "dayAt", n: 1, hour: 12 } }),
  recovery({ id: "old", name: "Old Payment", sheetTab: "Old_Payment_Reminder2.0", prefix: "ODR", rounds: 3, moveTo: "batch",
    first: { type: "thursdayAt", hour: 14, from: "ts" }, check: { type: "dayAt", n: 1, hour: 14 }, call: { type: "thursdayAt", hour: 14, after: true } }),
  recovery({ id: "batch", name: "Batch Shifting", sheetTab: "Batch_Shifting2.0", prefix: "BS", rounds: 3, moveTo: "old",
    first: { type: "anchorAt", hour: 12, from: "ts" }, check: { type: "dayAt", n: 1, hour: 12 }, call: { type: "thursdayAt", hour: 14, after: true } }),
  referral({ id: "iaf", name: "Invite a Friend", sheetTab: "Invite_a_friend", prefix: "IAF", days: 2, verb: "Call" }),
  referral({ id: "accountability", name: "Accountability Calls", sheetTab: "Accountability_Calls", prefix: "AC", days: 10, verb: "Accountability call" }),
  onboarding("super", "Super Referral Onboarding", "Onboarding_FMS_super_referal"),
  { id: "verify", name: "Payment Verification", sheetTab: "Due_Payment_Verification", prefix: "DPV", success: ["Done"],
    steps: [{ key: "v1", name: "Verify payment", kind: "verify", checks: [], due: { type: "workdays", n: 15, from: "ts" } }] },
];

export const pipeline = (id) => PIPELINES.find((p) => p.id === id) || null;
export const stepIndex = (p, key) => p.steps.findIndex((s) => s.key === key);
