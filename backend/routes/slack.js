import express from "express";
import crypto from "crypto";
import { URLSearchParams } from "url";
import Ticket from "../models/Ticket.js";
import HelpSlip from "../models/HelpSlip.js";
import Doer from "../models/Doer.js";
import User from "../models/User.js";
import { decideLeave } from "../attendance/routes.js";
import { leaveText } from "../attendance/service.js";
import { AttProfile } from "../attendance/models.js";
import { hasApp } from "../utils/access.js";
import { resolveSlackId, respondToInteraction, buildUpdatedMessage, buildClosedNote } from "../utils/slack.js";
import { runTicketReminders, inReminderWindow } from "../utils/ticketReminders.js";
import { buildUpdatedSlipMessage } from "../utils/slipSlack.js";
import { runSlipReminders } from "../utils/slipReminders.js";

// Mounted in server.js BEFORE express.json(), because Slack signs the exact
// raw request body and we must verify those bytes untouched.
const router = express.Router();
router.use(express.raw({ type: "*/*", limit: "1mb" }));

const safeEqual = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

function verifySlack(req, secretName = "SLACK_SIGNING_SECRET") {
  const secret = process.env[secretName];
  if (!secret) return { ok: false, status: 503, error: `${secretName} is not set on the server` };
  const ts = req.headers["x-slack-request-timestamp"];
  const sig = req.headers["x-slack-signature"];
  if (!ts || !sig || !Buffer.isBuffer(req.body)) return { ok: false, status: 401, error: "Missing Slack signature" };
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return { ok: false, status: 401, error: "Stale request" }; // replay guard
  const expected = "v0=" + crypto.createHmac("sha256", secret).update(`v0:${ts}:${req.body.toString("utf8")}`).digest("hex");
  return safeEqual(expected, sig) ? { ok: true } : { ok: false, status: 401, error: "Bad signature" };
}

const ephemeral = (text) => ({ response_type: "ephemeral", replace_original: false, text });

// Slack user -> Doer, via the Slack ID stored on the Doer (or SLACK_USER_IDS fallback).
async function doerForSlackUser(slackUserId) {
  const doers = await Doer.find({ active: { $ne: false } }).lean();
  return doers.find((d) => resolveSlackId(d) === String(slackUserId).toUpperCase()) || null;
}

async function handleAction(payload) {
  const responseUrl = payload.response_url;
  const action = (payload.actions || [])[0];
  if (!action || !responseUrl) return;
  const kind = action.action_id === "ticket_resolved" ? "Resolved" : action.action_id === "ticket_ongoing" ? "In Progress" : null;
  if (!kind) return;

  const clicker = await doerForSlackUser(payload.user?.id);
  if (!clicker) {
    return respondToInteraction(responseUrl, ephemeral("I can't tell who you are — ask an admin to add your Slack ID in the Doer List, then try again."));
  }

  if (!/^[a-f0-9]{24}$/i.test(String(action.value))) return;
  const ticket = await Ticket.findById(action.value);
  if (!ticket) {
    return respondToInteraction(responseUrl, { replace_original: true, ...buildClosedNote("This help ticket no longer exists.") });
  }

  // Same rule as the website: ONLY the assignee may update it (not admins).
  if (String(ticket.assignedTo) !== String(clicker._id)) {
    return respondToInteraction(responseUrl, ephemeral(`Only ${ticket.assignedToName || "the assignee"} can update ticket #${ticket.ticketNo}.`));
  }

  // Already closed on the website? Don't reopen it from a stale Slack button.
  if (ticket.status === "Resolved" && kind !== "Resolved") {
    return respondToInteraction(responseUrl, {
      replace_original: true,
      ...buildUpdatedMessage({ ticket: ticket.toObject(), assignedTo: { name: ticket.assignedToName }, pc: { name: ticket.pcAccountableName }, status: "Resolved", actorName: "" }),
    });
  }

  if (ticket.status !== kind) {
    ticket.status = kind;
    ticket.resolvedAt = kind === "Resolved" ? new Date() : null;
    if (kind === "Resolved" && !ticket.resolutionNote) ticket.resolutionNote = `Marked resolved from Slack by ${clicker.name}.`;
  }
  ticket.lastUpdatedVia = `Slack (${clicker.name})`;
  await ticket.save();

  const [assignee, pc] = await Promise.all([
    Doer.findById(ticket.assignedTo).lean(),
    ticket.pcAccountable ? Doer.findById(ticket.pcAccountable).lean() : null,
  ]);
  await respondToInteraction(responseUrl, {
    replace_original: true,
    ...buildUpdatedMessage({
      ticket: ticket.toObject(),
      assignedTo: { name: assignee?.name || ticket.assignedToName, slackId: assignee?.slackId },
      pc: pc ? { name: pc.name, slackId: pc.slackId } : { name: ticket.pcAccountableName },
      status: kind,
      actorName: clicker.name,
    }),
  });
}

// Help Slip buttons (9th app) — same rules as the ticket buttons, own collection + messages.
async function handleSlipAction(payload) {
  const responseUrl = payload.response_url;
  const action = (payload.actions || [])[0];
  if (!action || !responseUrl) return;
  const kind = action.action_id === "slip_resolved" ? "Resolved" : action.action_id === "slip_ongoing" ? "In Progress" : null;
  if (!kind) return;

  const clicker = await doerForSlackUser(payload.user?.id);
  if (!clicker) {
    return respondToInteraction(responseUrl, ephemeral("I can't tell who you are — ask an admin to add your Slack ID in the Doer List, then try again."));
  }

  if (!/^[a-f0-9]{24}$/i.test(String(action.value))) return;
  const slip = await HelpSlip.findById(action.value);
  if (!slip) {
    return respondToInteraction(responseUrl, { replace_original: true, ...buildClosedNote("This Help Slip no longer exists.") });
  }

  // Same rule as the website: ANYONE may press Resolved; "In Progress" is only for the person it was raised to.
  // A name that is not in the Doer List has no inbox, so the submitter updates it instead.
  if (kind !== "Resolved" && String(slip.raisedTo || slip.submittedBy) !== String(clicker._id)) {
    return respondToInteraction(responseUrl, ephemeral(`Only ${slip.raisedTo ? slip.raisedToName || "the person it was raised to" : slip.submittedByName} can update Help Slip #${slip.slipNo}.`));
  }

  // Already closed on the website? Don't reopen it from a stale Slack button.
  if (slip.status === "Resolved" && kind !== "Resolved") {
    return respondToInteraction(responseUrl, {
      replace_original: true,
      ...buildUpdatedSlipMessage({ slip: slip.toObject(), raisedTo: { name: slip.raisedToName }, pc: { name: slip.pcAccountableName }, status: "Resolved", actorName: "" }),
    });
  }

  if (slip.status !== kind) {
    slip.status = kind;
    slip.resolvedAt = kind === "Resolved" ? new Date() : null;
    if (kind === "Resolved" && !slip.resolutionNote) slip.resolutionNote = `Marked resolved from Slack by ${clicker.name}.`;
  }
  slip.lastUpdatedVia = `Slack (${clicker.name})`;
  await slip.save();

  const [assignee, pc] = await Promise.all([
    Doer.findById(slip.raisedTo).lean(),
    slip.pcAccountable ? Doer.findById(slip.pcAccountable).lean() : null,
  ]);
  await respondToInteraction(responseUrl, {
    replace_original: true,
    ...buildUpdatedSlipMessage({
      slip: slip.toObject(),
      raisedTo: { name: assignee?.name || slip.raisedToName, slackId: assignee?.slackId },
      pc: pc ? { name: pc.name, slackId: pc.slackId } : { name: slip.pcAccountableName },
      status: kind,
      actorName: clicker.name,
    }),
  });
}

// Leave buttons (Attendance Bot, its own Slack app and signing secret).
const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

async function handleLeaveAction(payload) {
  const responseUrl = payload.response_url;
  const action = (payload.actions || [])[0];
  const decision = action?.action_id === "att_approve" ? "approve" : action?.action_id === "att_reject" ? "reject" : null;
  if (!decision || !responseUrl) return;
  const say = (text) => respondToInteraction(responseUrl, ephemeral(text));

  const doer = await doerForSlackUser(payload.user?.id);
  const user = doer?.email ? await User.findOne({ email: String(doer.email).toLowerCase() }) : null;
  if (!user || user.active === false || !hasApp(user, "attendance")) {
    return say("I can't match you to an Attendance login. Ask an admin to add your Slack ID in the Doer List, under your login email.");
  }

  const note = String(payload.state?.values?.reason?.note?.value || "").trim().slice(0, 300);
  const out = await decideLeave(user, action.value, decision, decision === "reject" ? note : "");
  if (out.error && !(out.code === 409 && out.leave)) return say(out.error);

  const l = out.leave;
  const profile = out.profile || (await AttProfile.findById(l.profileId).lean());
  const why = l.decisionNote ? `\nRejection reason: ${esc(l.decisionNote)}` : "";
  const text = `*${l.status}* · leave request from *${esc(profile?.name)}*\n${esc(leaveText(l))}${l.reason ? `\nReason: ${esc(l.reason)}` : ""}\nBy ${esc(l.decidedByName || "-")}${why}`;
  await respondToInteraction(responseUrl, { replace_original: true, text, blocks: [{ type: "section", text: { type: "mrkdwn", text } }] });
}

router.post("/attendance", (req, res) => {
  const v = verifySlack(req, "SLACK_ATTENDANCE_SIGNING_SECRET");
  if (!v.ok) return res.status(v.status).json({ error: v.error });
  let payload;
  try {
    payload = JSON.parse(new URLSearchParams(req.body.toString("utf8")).get("payload") || "");
  } catch {
    return res.status(400).json({ error: "Bad payload" });
  }
  res.status(200).end(); // within Slack's 3 seconds; the work happens after
  if (payload.type === "block_actions") handleLeaveAction(payload).catch((err) => console.error("[slack/attendance]", err));
});

// Slack posts button clicks here (Interactivity -> Request URL).
router.post("/interactions", (req, res) => {
  const v = verifySlack(req);
  if (!v.ok) return res.status(v.status).json({ error: v.error });

  let payload;
  try {
    payload = JSON.parse(new URLSearchParams(req.body.toString("utf8")).get("payload") || "");
  } catch {
    return res.status(400).json({ error: "Bad payload" });
  }
  // Slack requires an answer within 3 seconds — acknowledge now, work after.
  res.status(200).end();
  if (payload.type !== "block_actions") return;
  // Help Slip buttons have action ids slip_*, Help Ticket buttons ticket_*.
  const isSlip = String((payload.actions || [])[0]?.action_id || "").startsWith("slip_");
  (isSlip ? handleSlipAction(payload) : handleAction(payload)).catch((err) => console.error("[slack/interactions]", err));
});

// For an external scheduler (Render free tier sleeps, so in-process cron can
// miss its hour): GET/POST /api/slack/reminders?key=<TICKET_CRON_SECRET>.
// Honors the 9:00–21:00 IST window unless &force=1.
router.all("/reminders", async (req, res) => {
  const secret = process.env.TICKET_CRON_SECRET;
  const key = String(req.query.key || req.headers["x-cron-key"] || "");
  if (!secret) return res.status(503).json({ error: "TICKET_CRON_SECRET is not set" });
  if (!safeEqual(key, secret)) return res.status(401).json({ error: "Bad key" });
  try {
    if (req.query.force !== "1" && !inReminderWindow()) return res.json({ skipped: "outside reminder hours" });
    // Help Tickets first, then Help Slips (own channel). One failing must not hide the other's result.
    const tickets = await runTicketReminders();
    const slips = await runSlipReminders().catch((err) => ({ error: err.message }));
    res.json({ ...tickets, slips });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
