// Cancels AGAIN the orders the "low RTO risk" sweep wrongly brought back to Dispatch (customer said no / wrong number / no response).
//   node recancel-restored.mjs                    DRY RUN: lists what it would cancel and what it leaves for a person. Changes nothing.
//   node recancel-restored.mjs --live             cancels them (same cancel as the team uses: also cancels in Shiprocket + Shopify).
//   Options: --only 3122,3133   --keep 3297,3751 (never touch these)   --limit 10
// Only orders still waiting in the Dispatch queue are touched. Orders already dispatched are NOT handled here (see shiprocket-cleanup.mjs).
// Left for a person (not cancelled): cancelled because of a courier issue, or "customer will not be available at delivery time".
import "dotenv/config";
import mongoose from "mongoose";
import { createRequire } from "module";
const require = createRequire(import.meta.url);
const live = process.argv.includes("--live");
const list = (flag) => { const i = process.argv.indexOf(flag); return i > -1 ? String(process.argv[i + 1] || "").split(",").map((x) => Number(x.trim().replace("#", ""))).filter((n) => Number.isInteger(n) && n > 0) : null; };
const only = list("--only"); const keep = list("--keep") || [];
if (process.argv.includes("--only") && !only.length) { console.error("--only needs order numbers"); process.exit(1); }
const li = process.argv.indexOf("--limit"); const limit = li > -1 ? Number(process.argv[li + 1]) || 0 : 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await mongoose.connect(process.env.MONGO_URI);
const { DeskOrder } = require("./orders/src/models");
const svc = require("./orders/src/services/deskService");
const user = { id: "system", name: "System", role: "admin" };
const follow = /(brought back|restor|reopen|cancelled in (shiprocket|shopify|shipway) too|not cancelled in|in shiprocket too|in shopify too|tag .team-cancelled)/i;
const person = /(courier issue|not be available at the time)/i; // a human decides these
let docs = await DeskOrder.find({ stage: "dispatch", log: { $elemMatch: { action: "restore", label: /low RTO risk/i } } }).select("orderId stage log").lean();
docs.sort((a, b) => a.orderId - b.orderId);
if (only) docs = docs.filter((d) => only.includes(d.orderId));
console.log(`${live ? "LIVE" : "DRY RUN"}: ${docs.length} restored order(s) still in the Dispatch queue\n`);
const tally = {}; let done = 0;
for (const d of docs) {
  const log = d.log || [];
  const ri = log.map((l) => l.action === "restore" && /low RTO risk/i.test(l.label || "")).lastIndexOf(true);
  const c = log.slice(0, ri).filter((l) => /cancel/i.test(`${l.action || ""} ${l.label || ""}`) && !follow.test(`${l.action || ""} ${l.label || ""}`)).pop();
  const auto = c && /auto-?cancel/i.test(c.label || "");
  const reason = c ? (auto ? "No response after 6 follow-ups (DNP)" : String(c.reason || c.label || "").trim()) : "";
  const tag = `#${d.orderId}`;
  if (keep.includes(d.orderId)) { console.log(`${tag}  kept (--keep)`); tally.kept = (tally.kept || 0) + 1; continue; }
  if (!c || reason.length < 2) { console.log(`${tag}  LEFT FOR A PERSON: original cancel reason not found`); tally.person = (tally.person || 0) + 1; continue; }
  if (person.test(reason)) { console.log(`${tag}  LEFT FOR A PERSON: was cancelled for "${reason.slice(0, 70)}"`); tally.person = (tally.person || 0) + 1; continue; }
  if (limit && done >= limit) break;
  console.log(`${tag}  cancel again  (original: ${reason.slice(0, 60)}${c.by ? `, by ${c.by}` : ""})`);
  tally.cancel = (tally.cancel || 0) + 1; done++;
  if (!live) continue;
  try {
    await svc.act(user, d.orderId, "cancel", { reason: reason.slice(0, 120), note: `Cancelled again: the low-RTO-risk sweep brought it back to Dispatch by mistake. Original cancel: ${reason.slice(0, 120)}${c.by ? ` (${c.by})` : ""}.` });
    console.log("        done");
  } catch (e) { console.log(`        FAILED: ${e.message}`); tally.failed = (tally.failed || 0) + 1; }
  await sleep(1500); // dispatchCancel cancels in Shiprocket + Shopify in the background
}
console.log("\nSummary:", tally);
if (!live) console.log("\nNothing was changed. Run again with --live to apply.");
else { console.log("\nWaiting 20s for the Shiprocket / Shopify cancels to finish..."); await sleep(20000); }
process.exit(0);
