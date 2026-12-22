// Attendance — database helpers shared by the routes. The rules themselves live in rules.js (pure, unit-tested).
import mongoose from "mongoose";
import User from "../models/User.js";
import { attRolesOf } from "../utils/access.js";
import { AttProfile, AttTimeline, AttAssignment, AttDay, AttLeave, AttHoliday, AttLock, AttNotice, getSettings } from "./models.js";
import * as R from "./rules.js";

export const isId = (id) => mongoose.isValidObjectId(id);
export const sid = (x) => String(x?._id ?? x ?? "");
export const clean = (v, max) => String(v ?? "").trim().slice(0, max);

// What the signed-in person can do here. Hub admins are the Attendance Admin; coordinator / leader come from the Users page.
export function who(req) {
  const roles = attRolesOf(req.user);
  const admin = req.user.role === "admin";
  const coordinator = roles.includes("coordinator");
  return { admin, coordinator, leader: roles.includes("leader"), canMark: admin || coordinator };
}
export const needMark = (req, res, next) => (who(req).canMark ? next() : res.status(403).json({ error: "Only the Coordinator or Admin can do that" }));
export const needAdmin = (req, res, next) => (who(req).admin ? next() : res.status(403).json({ error: "Admins only" }));
export const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

export const myProfile = (req) => AttProfile.findOne({ userId: req.user._id });

// The default approver of a new team member: the (first) Coordinator, as the spec asks for launch.
export async function defaultApproverId() {
  const u = await User.findOne({ attendanceRoles: "coordinator", active: { $ne: false } }).sort({ createdAt: 1 }).select("_id").lean();
  return u?._id || null;
}

// ---- loaders ----------------------------------------------------------------------------------------------------------
export async function loadTimelines() {
  const list = await AttTimeline.find().sort({ name: 1 }).lean();
  return new Map(list.map((t) => [sid(t), { ...t, _id: sid(t) }]));
}
export async function loadAssignments(profileIds) {
  const rows = await AttAssignment.find({ profileId: { $in: profileIds } }).lean();
  const by = new Map();
  for (const a of rows) {
    const k = sid(a.profileId);
    if (!by.has(k)) by.set(k, []);
    by.get(k).push({ effectiveFrom: a.effectiveFrom, timelineId: sid(a.timelineId) });
  }
  return by;
}
export async function loadDays(profileIds, from, to) {
  const rows = await AttDay.find({ profileId: { $in: profileIds }, date: { $gte: from, $lte: to } }).lean();
  const by = new Map();
  for (const d of rows) {
    const k = sid(d.profileId);
    if (!by.has(k)) by.set(k, new Map());
    by.get(k).set(d.date, d);
  }
  return by;
}
export async function loadHolidays(from, to) {
  const rows = await AttHoliday.find({ date: { $gte: from, $lte: to } }).sort({ date: 1 }).lean();
  const by = new Map();
  for (const h of rows) {
    if (!by.has(h.date)) by.set(h.date, []);
    by.get(h.date).push(h);
  }
  return { list: rows, byDate: by };
}
export async function lockOf(ym) {
  return AttLock.findOne({ month: ym }).lean();
}
export async function lockedSet(months) {
  const rows = await AttLock.find({ month: { $in: months } }).lean();
  return new Set(rows.map((r) => r.month));
}

// Everything needed to read a set of people's cells for a month.
export async function monthData(profiles, ym) {
  const ids = profiles.map((p) => p._id);
  const from = R.monthStart(ym), to = R.monthEnd(ym);
  const [timelines, assignments, days, holidays] = await Promise.all([loadTimelines(), loadAssignments(ids), loadDays(ids, from, to), loadHolidays(from, to)]);
  return { ym, timelines, assignments, days, holidays };
}

// One person's month: cells, whether they are in the allowance, totals.
export function personMonth(profile, data, settings) {
  const k = sid(profile);
  const assignments = data.assignments.get(k) || [];
  const cells = R.monthCells(profile, data.ym, { assignments, timelines: data.timelines, daysByDate: data.days.get(k), holidaysByDate: data.holidays.byDate });
  // Allowance depends on the Timeline in force at the end of the person's month.
  const last = profile.exitDate && profile.exitDate < R.monthEnd(data.ym) ? profile.exitDate : R.monthEnd(data.ym);
  const timelineNow = R.timelineOn(assignments, data.timelines, last);
  const eligible = R.allowanceEligible(profile, timelineNow);
  const opts = { eligible, compForAll: settings.compForAll };
  return { cells, timeline: timelineNow, eligible, opts, summary: R.summarize(profile, cells, opts), totals: R.gridTotals(profile, cells, opts) };
}

// Profiles employed at some point in a month (a person who left in the month stays on that month's grid and export).
export function overlapFilter(ym) {
  return { $and: [{ $or: [{ joiningDate: null }, { joiningDate: { $lte: R.monthEnd(ym) } }] }, { $or: [{ exitDate: null }, { exitDate: { $gte: R.monthStart(ym) } }] }] };
}

// Extra Holidays / Short Leaves already used in a month: days on the grid (approved or marked) + still-Pending requests.
export async function usedAllowance(profileId, ym, { exceptLeaveId = null } = {}) {
  const [days, pending] = await Promise.all([
    AttDay.find({ profileId, date: { $gte: R.monthStart(ym), $lte: R.monthEnd(ym) }, status: { $in: ["EH", "SL"] } }, "status leaveRequestId").lean(),
    AttLeave.find({ profileId, status: "Pending", type: { $in: ["EH", "SL"] }, startDate: { $gte: R.monthStart(ym), $lte: R.monthEnd(ym) }, ...(exceptLeaveId ? { _id: { $ne: exceptLeaveId } } : {}) }, "type").lean(),
  ]);
  const used = { EH: 0, SL: 0 };
  for (const d of days) if (!(exceptLeaveId && sid(d.leaveRequestId) === String(exceptLeaveId))) used[d.status] += 1;
  for (const l of pending) used[l.type] += 1;
  return used;
}

// Dates that already carry a leave for this person (Pending / Approved request, or a leave marked on the grid).
export async function busyDates(profileId, from, to, { exceptLeaveId = null } = {}) {
  const [leaves, days] = await Promise.all([
    AttLeave.find({ profileId, status: { $in: ["Pending", "Approved"] }, startDate: { $lte: to }, endDate: { $gte: from }, ...(exceptLeaveId ? { _id: { $ne: exceptLeaveId } } : {}) }, "startDate endDate").lean(),
    AttDay.find({ profileId, date: { $gte: from, $lte: to }, status: { $in: ["EH", "SL", "LC", "LE", "AU", "CO"] } }, "date leaveRequestId").lean(),
  ]);
  const set = new Set();
  for (const l of leaves) for (const d of R.eachDate(l.startDate, l.endDate)) set.add(d);
  for (const d of days) if (!(exceptLeaveId && sid(d.leaveRequestId) === String(exceptLeaveId))) set.add(d.date);
  return set;
}

// The context planLeave() needs for one person and one date range.
export async function leaveContext(profile, from, to, { today, onBehalf = false, isDecision = false, exceptLeaveId = null }) {
  const settings = await getSettings();
  const months = [...new Set(R.eachDate(from, to).map(R.monthOf))];
  const [assignments, timelines, days, holidays, locks, busy] = await Promise.all([
    loadAssignments([profile._id]), loadTimelines(), loadDays([profile._id], from, to), loadHolidays(from, to), lockedSet(months), busyDates(profile._id, from, to, { exceptLeaveId }),
  ]);
  const k = sid(profile);
  const asg = assignments.get(k) || [];
  const dayMap = days.get(k);
  const balanceCache = new Map();
  const balances = {};
  for (const ym of months) {
    const used = await usedAllowance(profile._id, ym, { exceptLeaveId });
    const last = profile.exitDate && profile.exitDate < R.monthEnd(ym) ? profile.exitDate : R.monthEnd(ym);
    balances[ym] = R.balanceOf(R.allowanceEligible(profile, R.timelineOn(asg, timelines, last)), used);
  }
  return {
    today, profile, settings, onBehalf, isDecision,
    cellFor: (date) => R.cellOn(profile, date, dayMap?.get(date), holidays.byDate.get(date), R.timelineOn(asg, timelines, date)),
    isLocked: (ym) => locks.has(ym),
    balance: (ym) => balances[ym] || R.balanceOf(false, {}),
    busyDates: busy,
  };
}

// Put a leave's days on the grid (or take them off again).
export async function applyLeaveDays(leave, dates, actor) {
  if (!dates.length) return;
  await AttDay.bulkWrite(
    dates.map(({ date, part }) => ({
      updateOne: {
        filter: { profileId: leave.profileId, date },
        update: { $set: { status: leave.type, part, fromTime: leave.fromTime || "", toTime: leave.toTime || "", leaveRequestId: leave._id, updatedBy: actor?._id || null, updatedByName: actor?.name || "" } },
        upsert: true,
      },
    }))
  );
}
export const clearLeaveDays = (leaveId) => AttDay.deleteMany({ leaveRequestId: leaveId });

// ---- notifications (in-app only) ---------------------------------------------------------------------------------------
export async function notify(userId, title, body = "", link = "/attendance") {
  if (!userId) return;
  try { await AttNotice.create({ userId, title, body, link }); } catch (e) { console.error("[attendance] notification failed:", e.message); }
}

export const leaveText = (l) => {
  const label = R.LEAVE_LABEL[l.type];
  const when = l.startDate === l.endDate ? l.startDate : `${l.startDate} to ${l.endDate}`;
  const bit = l.type === "SL" ? ` ${l.fromTime}–${l.toTime}` : l.part === "first" ? " (first half)" : l.part === "second" ? " (second half)" : "";
  return `${label} · ${when}${bit}`;
};
