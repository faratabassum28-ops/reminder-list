// Slack integration for Help Slips (9th app) — the same flow as Help Tickets
// (utils/slack.js) but posting to its OWN channel (#help-slip).
//
//  * New slip                 -> posted to the channel (with action buttons)
//  * Due tomorrow reminder    -> posted to the channel, @-pings the person it was raised to
//  * Overdue reminder (daily) -> posted to the channel, @-pings the same person
//  * Button clicks in Slack   -> handled by routes/slack.js (action ids slip_ongoing / slip_resolved)
//
// Posting uses a SEPARATE Incoming Webhook: SLACK_HELPSLIP_WEBHOOK_URL (create it in the same Slack
// app that owns SLACK_WEBHOOK_URL, and pick the #help-slip channel). There is deliberately NO fallback
// to SLACK_WEBHOOK_URL: if the Help Slip webhook isn't set, Slack posting is skipped instead of
// leaking Help Slips into the Help Tickets channel.
//
// Buttons and @mentions reuse the Help Tickets setup: same SLACK_SIGNING_SECRET / Interactivity
// Request URL (https://<backend>/api/slack/interactions) and the same Slack IDs on the Doer List.

import { mention, daysOverdue, respondToInteraction } from "./slack.js";

export { respondToInteraction };

// Slack only treats these three characters as special in message text.
const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const fmtIST = (d) =>
  new Date(d).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" });
const nameOf = (p) => (typeof p === "object" ? p?.name : p) || "";
const clip = (s, n) => (String(s || "").length > n ? String(s).slice(0, n) + "…" : String(s || ""));

export const slipSlackEnabled = () => Boolean(process.env.SLACK_HELPSLIP_WEBHOOK_URL);

// ---------------------------------------------------------------- blocks ---
// Buttons carry only the slip's database id. Who may press them is checked
// server-side in routes/slack.js — never trust the button itself.
function actionButtons(slipId, { ongoingLabel = "Still Ongoing", showOngoing = true } = {}) {
  const elements = [];
  if (showOngoing) {
    elements.push({
      type: "button",
      action_id: "slip_ongoing",
      text: { type: "plain_text", text: ongoingLabel, emoji: true },
      value: String(slipId),
    });
  }
  elements.push({
    type: "button",
    action_id: "slip_resolved",
    style: "primary",
    text: { type: "plain_text", text: "Resolved", emoji: true },
    value: String(slipId),
    confirm: {
      title: { type: "plain_text", text: "Mark as resolved?" },
      text: { type: "plain_text", text: "This closes the Help Slip on the website too." },
      confirm: { type: "plain_text", text: "Yes, resolved" },
      deny: { type: "plain_text", text: "Cancel" },
    },
  });
  return { type: "actions", block_id: `slip_actions_${slipId}`, elements };
}

const section = (text) => ({ type: "section", text: { type: "mrkdwn", text: String(text).slice(0, 2900) } });

// Same field order as the Help-Slip form message.
function detailLines({ slip, raisedTo, pc }) {
  return [
    `Slip No : #${slip.slipNo}`,
    `Submitted By : *${esc(slip.submittedByName || nameOf(slip.submittedBy))}*`,
    slip.department ? `Department : ${esc(slip.department)}` : null,
    `Raised To : *${esc(nameOf(raisedTo) || slip.raisedToName)}*`,
    nameOf(pc) ? `PC : ${esc(nameOf(pc))}` : null,
    "",
    `Query : ${esc(clip(slip.query, 1500))}`,
    "",
    `1st Best Solution : ${esc(slip.solution1 || "")}`,
    `2nd Best Solution : ${esc(slip.solution2 || "")}`,
    `3rd Best Solution : ${esc(slip.solution3 || "")}`,
    slip.plannedResolution ? `Planned Resolution : ${fmtIST(slip.plannedResolution)}` : null,
  ].filter((l) => l !== null);
}

const uniquePings = (people) => {
  const seen = new Set();
  return people
    .filter((p) => p && nameOf(p))
    .map(mention)
    .filter((m) => m && !seen.has(m) && seen.add(m))
    .join(" ");
};

/**
 * kind: "new" | "dueSoon" | "overdue"
 * slip: plain slip doc (needs _id, slipNo, query, submittedByName, ...)
 * raisedTo / pc: { name, slackId }
 */
export function buildSlipMessage(kind, { slip, raisedTo, pc, now = new Date() }) {
  const lines = detailLines({ slip, raisedTo, pc });
  let headline, fallback;

  if (kind === "dueSoon") {
    headline = `⏰ *Help-Slip due tomorrow* ${uniquePings([raisedTo])}`.trim();
    fallback = `Help Slip #${slip.slipNo} is due tomorrow (${nameOf(raisedTo)})`;
    lines.push("", `Status : ${slip.status}`, "_Please update it below once there is progress._");
  } else if (kind === "overdue") {
    const n = daysOverdue(slip.plannedResolution, now);
    headline = `🚨 *Help-Slip OVERDUE${n ? ` by ${n} day${n === 1 ? "" : "s"}` : ""}* ${uniquePings([raisedTo])}`.trim();
    fallback = `Help Slip #${slip.slipNo} is overdue (${nameOf(raisedTo)})`;
    lines.push("", `Status : ${slip.status}`, "_Is it still ongoing, or already resolved? Tap a button below._");
  } else {
    headline = `*New Help-Slip is Filled* ${uniquePings([pc, raisedTo])}`.trim();
    fallback = `New Help Slip #${slip.slipNo} for ${nameOf(raisedTo)}`;
  }

  return {
    text: fallback,
    blocks: [
      section(headline),
      section(lines.join("\n")),
      kind === "new" ? actionButtons(slip._id, { ongoingLabel: "In Progress" }) : actionButtons(slip._id, { showOngoing: true }),
    ],
  };
}

// What the original message becomes after someone presses a button.
export function buildUpdatedSlipMessage({ slip, raisedTo, pc, status, actorName }) {
  const lines = detailLines({ slip, raisedTo, pc });
  const by = actorName ? ` by *${esc(actorName)}*` : "";
  if (status === "Resolved") {
    lines.push("", `✅ *Resolved*${by} — updated on the website.`);
    return {
      text: `Help Slip #${slip.slipNo} resolved`,
      blocks: [section(`✅ *Help-Slip #${slip.slipNo} — Resolved*`), section(lines.join("\n"))],
    };
  }
  lines.push("", `🔄 *Still ongoing*${by} — status set to *In Progress* on the website.`);
  return {
    text: `Help Slip #${slip.slipNo} still ongoing`,
    blocks: [
      section(`🔄 *Help-Slip #${slip.slipNo} — In Progress*`),
      section(lines.join("\n")),
      // Keep a Resolved button so it can be closed straight from here later.
      actionButtons(slip._id, { showOngoing: false }),
    ],
  };
}

// ------------------------------------------------------------------ post ---
export async function postToSlipSlack(payload) {
  const url = process.env.SLACK_HELPSLIP_WEBHOOK_URL;
  if (!url) return { skipped: true };
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`Slack replied ${res.status} ${await res.text().catch(() => "")}`);
    return { ok: true };
  } catch (err) {
    console.warn("[slip-slack] post failed:", err.message);
    return { ok: false, error: err.message };
  }
}

// New slip just filed. `slip` must be the saved document (plain object).
export function notifySlipSlack({ slip, raisedTo, pc }) {
  return postToSlipSlack(buildSlipMessage("new", { slip, raisedTo, pc }));
}
