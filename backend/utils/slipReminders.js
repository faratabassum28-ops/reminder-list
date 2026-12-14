// Help Slip reminders -> the #help-slip Slack channel. Same rules as Help Tickets
// (utils/ticketReminders.js):
//
// For every slip that is still Open or In Progress AND has a planned resolution date:
//   * DAY BEFORE : planned date (IST calendar day) is tomorrow -> one "due tomorrow" post,
//                  @-pinging the person it was raised to.
//   * OVERDUE    : planned time has passed -> one post per IST day until resolved.
// Both posts carry "Still Ongoing" / "Resolved" buttons (see routes/slack.js).
//
// Exactly-once: each reminder is CLAIMED with an atomic conditional update before posting, so two
// server instances (or a restart mid-run) can never double-send. If the Slack post fails, the claim
// is rolled back and the next run retries.
//
// Slips with no planned resolution date are never reminded (nothing to be "late" against).

import HelpSlip from "../models/HelpSlip.js";
import { getDoerMaps } from "./lookups.js";
import { buildSlipMessage, postToSlipSlack } from "./slipSlack.js";
import { sendMail } from "./mailer.js";

const IST_MS = 330 * 60 * 1000;
const DAY_MS = 86_400_000;
const istKey = (d) => new Date(new Date(d).getTime() + IST_MS).toISOString().slice(0, 10);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const person = (doer, fallbackName) => ({ name: doer?.name || fallbackName || "", slackId: doer?.slackId || "" });

async function sendOne(kind, slip, claimFilter, claimSet, rollbackSet, byId, now) {
  // Atomic claim — only one caller wins.
  const claimed = await HelpSlip.findOneAndUpdate(
    { _id: slip._id, status: { $ne: "Resolved" }, ...claimFilter },
    { $set: claimSet },
    { new: true }
  ).lean();
  if (!claimed) return "skipped";

  const msg = buildSlipMessage(kind, {
    slip: claimed,
    raisedTo: person(byId.get(String(claimed.raisedTo)), claimed.raisedToName),
    pc: claimed.pcAccountable ? person(byId.get(String(claimed.pcAccountable)), claimed.pcAccountableName) : null,
    now,
  });
  const assignee = byId.get(String(claimed.raisedTo));
  const r = await postToSlipSlack(msg);
  // Email the assignee too (best effort) so the reminder reaches them even if they miss the channel.
  if (assignee?.email) {
    const when = new Date(claimed.plannedResolution).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" });
    const label = kind === "dueSoon" ? "due tomorrow" : "OVERDUE";
    sendMail({
      to: assignee.email,
      subject: `Reminder: Help Slip #${claimed.slipNo} is ${label}`,
      text: `Help Slip #${claimed.slipNo} submitted by ${claimed.submittedByName} is ${label} (planned: ${when}).\n\nQuery: ${claimed.query}\n\nOpen Help Slip and mark it In Progress or Resolved.`,
    }).catch((err) => console.warn("[slip-reminders] email failed:", err.message));
  }
  if (r.ok || r.skipped) return "sent"; // Slack not configured -> email/in-app still count
  await HelpSlip.updateOne({ _id: slip._id }, { $set: rollbackSet }); // retry next run
  return "failed";
}

/**
 * Scan and post due reminders. Safe to call as often as you like.
 * Returns counts: { dueSoon, overdue, failed, checked }
 */
export async function runSlipReminders({ now = new Date() } = {}) {
  const todayKey = istKey(now);
  const tomorrowKey = istKey(new Date(now.getTime() + DAY_MS));

  const candidates = await HelpSlip.find({
    status: { $in: ["Open", "In Progress"] },
    plannedResolution: { $ne: null, $lt: new Date(now.getTime() + 2 * DAY_MS) },
  }).lean();

  const { byId } = await getDoerMaps();
  const out = { dueSoon: 0, overdue: 0, failed: 0, checked: candidates.length };
  let posted = 0;

  for (const s of candidates) {
    const planned = new Date(s.plannedResolution);
    const plannedIso = planned.toISOString();
    let result = null;

    if (planned.getTime() < now.getTime()) {
      if (s.lastOverdueReminderOn !== todayKey) {
        result = await sendOne(
          "overdue", s,
          { lastOverdueReminderOn: { $ne: todayKey } },
          { lastOverdueReminderOn: todayKey },
          { lastOverdueReminderOn: s.lastOverdueReminderOn || "" },
          byId, now
        );
        if (result === "sent") out.overdue++;
      }
    } else if (istKey(planned) === tomorrowKey && s.dueSoonRemindedFor !== plannedIso) {
      result = await sendOne(
        "dueSoon", s,
        { dueSoonRemindedFor: { $ne: plannedIso }, plannedResolution: planned },
        { dueSoonRemindedFor: plannedIso },
        { dueSoonRemindedFor: s.dueSoonRemindedFor || "" },
        byId, now
      );
      if (result === "sent") out.dueSoon++;
    }

    if (result === "failed") out.failed++;
    if (result === "sent" || result === "failed") {
      posted++;
      await sleep(1100); // Slack webhooks allow ~1 message/second
    }
  }

  if (posted) console.log(`[slip-reminders] due-tomorrow: ${out.dueSoon}, overdue: ${out.overdue}, failed: ${out.failed}`);
  return out;
}
