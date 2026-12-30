// What happens to a record when somebody logs a step. Pure: takes plain objects, returns the changes. No database here.
import { pipeline, stepIndex } from "./pipelines.js";
import { dueFor } from "./rules.js";

export class FlowError extends Error {
  constructor(msg, status = 400) { super(msg); this.status = status; }
}

export function startRecord(pipelineId, { ts = new Date(), anchor, holidays } = {}) {
  const p = pipeline(pipelineId);
  if (!p) throw new FlowError("Unknown workflow");
  const step = p.steps[0];
  const due = dueFor(step.due, { ts, anchor, holidays });
  return { pipeline: p.id, ts, anchor, step: step.key, due, state: "open", lastStatus: "", checks: [], log: [] };
}

export function logStep(rec, { stepKey, status, next, note = "", checks, by = "", at = new Date(), holidays = new Set() }) {
  const p = pipeline(rec.pipeline);
  if (rec.state !== "open") throw new FlowError("This record is already closed", 409);
  if (stepKey && stepKey !== rec.step) throw new FlowError("Someone else already logged this step. Refresh and try again.", 409);
  const i = stepIndex(p, rec.step), step = p.steps[i];
  if (step.kind === "call" && !step.statuses.includes(status)) throw new FlowError(`Choose a status: ${step.statuses.join(", ")}`);
  if (step.kind !== "call") status = step.kind === "handoff" ? "Moved" : "Done";
  const ticked = Array.isArray(checks) ? (step.checks || []).filter((c) => checks.includes(c)) : [];
  const nextAt = next ? new Date(next) : null;
  if (nextAt && Number.isNaN(+nextAt)) throw new FlowError("The next follow-up date is not valid");
  if (nextAt && +nextAt <= +at) throw new FlowError("The next follow-up must be in the future");

  const entry = { at, by, step: step.key, status, note: String(note).slice(0, 2000), due: rec.due, next: nextAt, checks: ticked };
  const out = {
    ...rec, log: [...(rec.log || []), entry], lastStatus: status,
    checks: [...new Set([...(rec.checks || []), ...ticked])],
  };
  const close = (state) => ({ ...out, state, due: null, closedAt: at });
  const goTo = (j, followUp) => {
    const s = p.steps[j];
    return { ...out, step: s.key, due: followUp || dueFor(s.due, { ts: rec.ts, prev: at, prevDue: rec.due, anchor: rec.anchor, holidays }) };
  };

  if (step.kind === "handoff") return { ...close("moved"), moveTo: step.moveTo };
  const won = p.success.includes(status);
  if (step.kind === "call" && won) {
    if (p.jumpOnSuccess && stepIndex(p, p.jumpOnSuccess) > i) return goTo(stepIndex(p, p.jumpOnSuccess), null);
    if (!p.jumpOnSuccess) return { ...close("done"), ...(p.onSuccess ? { spawn: p.onSuccess } : {}) };
  }
  const nxt = p.steps[i + 1];
  // Last call of an onboarding used up without success: stay on it, so the person is not silently dropped.
  if (!nxt || (nxt.onlyByJump && !won)) {
    if (step.kind === "call" && status === "Call Again") return { ...out, due: nextAt || dueFor(step.due, { ts: rec.ts, prev: at, prevDue: rec.due, anchor: rec.anchor, holidays }) };
    return close(status === "Failed" ? "failed" : "done");
  }
  return goTo(i + 1, step.kind === "call" ? nextAt : null);
}
