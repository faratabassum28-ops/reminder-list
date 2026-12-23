// Leave requests -> their own Slack channel (SLACK_ATTENDANCE_WEBHOOK_URL).
// No fallback to another webhook: if it isn't set, nothing is posted.
// The reason is left out on purpose (it can be personal); approvers read it in the app.
import Doer from "../models/Doer.js";
import User from "../models/User.js";
import { mention } from "./slack.js";
import { getSettings } from "../attendance/models.js";

const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// Everyone who can decide this request, never the requester. If approvers are picked in Approval Settings: exactly those.
// Otherwise the named approver + every Coordinator, and if that leaves nobody, the Admins.
export async function leaveApproverIds(approverId, requesterId) {
  const ids = (list) => [...new Set(list.filter(Boolean).map(String))].filter((id) => id !== String(requesterId || ""));
  const { approverIds: chosen } = await getSettings();
  if (chosen.length) {
    const active = await User.find({ _id: { $in: chosen }, active: { $ne: false } }).select("_id").lean();
    return ids(active.map((u) => u._id));
  }
  const coords = await User.find({ attendanceRoles: "coordinator", active: { $ne: false } }).select("_id").lean();
  const found = ids([approverId, ...coords.map((u) => u._id)]);
  if (found.length) return found;
  const admins = await User.find({ role: "admin", active: { $ne: false } }).select("_id").lean();
  return ids(admins.map((u) => u._id));
}

export async function postLeaveSlack({ name, text, approverIds }) {
  const url = process.env.SLACK_ATTENDANCE_WEBHOOK_URL;
  if (!url) return;
  try {
    const users = await User.find({ _id: { $in: approverIds } }).select("name email").lean();
    const doers = await Doer.find({ email: { $in: users.map((u) => u.email) } }).select("email slackId").lean();
    const pings = users.map((u) => mention({ name: u.name, slackId: doers.find((d) => d.email === u.email)?.slackId })).join(" ");
    const r = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: `*New leave request* from *${esc(name)}*\n${esc(text)}\nApprovers: ${pings || "-"}\nApprove or reject it in Attendance > Approvals.` }),
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) throw new Error(`Slack replied ${r.status}`);
  } catch (e) {
    console.warn("[leave-slack] post failed:", e.message);
  }
}
