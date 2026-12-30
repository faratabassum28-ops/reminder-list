import { NoRecord, NoConfig } from "./models.js";
import { pipeline } from "./pipelines.js";
import { startRecord, FlowError } from "./engine.js";

const DEFAULTS = { doers: {}, holidays: [], bookingUrl: "", bookingKey: "", bookingFrom: "", autoAccountability: true };

export async function getCfg() {
  return { ...DEFAULTS, ...((await NoConfig.findById("main").lean())?.v || {}) };
}
export async function setCfg(patch) {
  const v = { ...(await getCfg()), ...patch };
  await NoConfig.findByIdAndUpdate("main", { v }, { upsert: true });
  return v;
}
export const holidaySet = (cfg) => new Set(cfg.holidays || []);

async function nextCode(prefix) {
  const c = await NoConfig.findByIdAndUpdate(`seq:${prefix}`, { $inc: { v: 1 } }, { upsert: true, new: true }).lean();
  return `${prefix}-${String(c.v).padStart(4, "0")}`;
}

const FIELDS = ["name", "email", "phone", "program", "amount", "paidThrough", "screenshot", "referredBy", "notes"];

// Adds a person to a workflow. Returns null when the same booking (dedupeKey) is already there.
export async function addRecord(pipelineId, data, { cfg, ts = new Date(), anchor, dedupeKey, fromCode } = {}) {
  const p = pipeline(pipelineId);
  if (!p) throw new FlowError("Unknown workflow");
  cfg = cfg || (await getCfg());
  if (dedupeKey && (await NoRecord.exists({ dedupeKey }))) return null;
  const base = startRecord(p.id, { ts, anchor, holidays: holidaySet(cfg) });
  const fields = Object.fromEntries(FIELDS.filter((f) => data[f] != null).map((f) => [f, data[f]]));
  try {
    return await NoRecord.create({ ...base, ...fields, code: await nextCode(p.prefix), dedupeKey, fromCode });
  } catch (e) {
    if (e.code === 11000 && dedupeKey) return null;
    throw e;
  }
}

export const personOf = (rec) => Object.fromEntries(FIELDS.map((f) => [f, rec[f]]));
