import mongoose from "mongoose";

// Attendance (10th app). Everything lives in the hub's own database under att_* collections.
// Dates are "YYYY-MM-DD" strings (India time), months "YYYY-MM": plain strings sort and compare correctly and never shift with time zones.
const { Schema } = mongoose;
const ref = (to) => ({ type: Schema.Types.ObjectId, ref: to });

// A person on the team (spec table `team_members`). Linked to a hub login when they have one (so they can raise leaves).
const profileSchema = new Schema(
  {
    userId: { ...ref("User"), default: null },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    phone: { type: String, trim: true, default: "", maxlength: 30 },
    department: { type: String, trim: true, default: "", maxlength: 80 },
    employmentType: { type: String, enum: ["Full-time", "Part-time", "Intern", "Probation"], default: "Full-time" },
    workMode: { type: String, enum: ["WFH", "In Office", "Hybrid"], default: "WFH" },
    // The approver of this person's leave requests (a hub login). Set to the Coordinator at launch; Admin can change it per person.
    teamLeaderId: { ...ref("User"), default: null },
    joiningDate: { type: String, default: null }, // null = employed since before records began
    exitDate: { type: String, default: null },
    active: { type: Boolean, default: true },
  },
  { timestamps: true, collection: "att_profiles" }
);
profileSchema.index({ userId: 1 }, { unique: true, partialFilterExpression: { userId: { $type: "objectId" } } });

// Reusable working hours + working days (spec: Work Timelines). Weekly off days are "every day that is not a working day".
const timelineSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, unique: true, maxlength: 60 },
    startTime: { type: String, default: "09:30" },
    endTime: { type: String, default: "18:30" },
    workingDays: { type: [Number], default: [1, 2, 3, 4, 5, 6] }, // 0 = Sunday
    allowanceApplies: { type: Boolean, default: true },
  },
  { timestamps: true, collection: "att_timelines" }
);

// Which Timeline a person is on, from which date (earlier days keep the old one).
const assignmentSchema = new Schema(
  { profileId: { ...ref("AttProfile"), required: true }, timelineId: { ...ref("AttTimeline"), required: true }, effectiveFrom: { type: String, required: true } },
  { timestamps: true, collection: "att_assignments" }
);
assignmentSchema.index({ profileId: 1, effectiveFrom: 1 }, { unique: true });

// One marked day. Only what a person marked / an approved leave put there: weekly offs and holidays are derived, never stored.
const daySchema = new Schema(
  {
    profileId: { ...ref("AttProfile"), required: true },
    date: { type: String, required: true },
    status: { type: String, enum: ["F", "H", "SL", "EH", "LC", "LE", "AU", "WW", "CO"], required: true },
    part: { type: String, enum: ["full", "first", "second"], default: "full" },
    fromTime: { type: String, default: "" },
    toTime: { type: String, default: "" },
    leaveRequestId: { ...ref("AttLeave"), default: null },
    updatedBy: { ...ref("User"), default: null },
    updatedByName: { type: String, default: "" },
  },
  { timestamps: { createdAt: false, updatedAt: true }, collection: "att_days" }
);
daySchema.index({ profileId: 1, date: 1 }, { unique: true });
daySchema.index({ date: 1 });
daySchema.index({ leaveRequestId: 1 }, { sparse: true });

const leaveSchema = new Schema(
  {
    profileId: { ...ref("AttProfile"), required: true },
    type: { type: String, enum: ["EH", "SL", "LC", "LE"], required: true },
    startDate: { type: String, required: true },
    endDate: { type: String, required: true },
    part: { type: String, enum: ["full", "first", "second"], default: "full" },
    fromTime: { type: String, default: "" },
    toTime: { type: String, default: "" },
    reason: { type: String, trim: true, default: "", maxlength: 500 },
    status: { type: String, enum: ["Pending", "Approved", "Rejected", "Cancelled"], default: "Pending" },
    approverId: { ...ref("User"), default: null },
    decidedBy: { ...ref("User"), default: null },
    decidedByName: { type: String, default: "" },
    decisionNote: { type: String, trim: true, default: "", maxlength: 300 },
    decidedAt: { type: Date, default: null },
    createdBy: { ...ref("User"), default: null },
    createdByName: { type: String, default: "" },
    cancelledAt: { type: Date, default: null },
  },
  { timestamps: true, collection: "att_leaves" }
);
leaveSchema.index({ profileId: 1, startDate: 1 });
leaveSchema.index({ status: 1, approverId: 1 });

const holidaySchema = new Schema(
  {
    date: { type: String, required: true },
    name: { type: String, required: true, trim: true, maxlength: 80 },
    type: { type: String, enum: ["full", "half"], default: "full" },
    appliesTo: { type: [String], default: [] }, // department names; empty = everyone
  },
  { timestamps: true, collection: "att_holidays" }
);
holidaySchema.index({ date: 1 });

const lockSchema = new Schema(
  { month: { type: String, required: true, unique: true }, lockedBy: { ...ref("User"), default: null }, lockedByName: { type: String, default: "" }, lockedAt: { type: Date, default: Date.now } },
  { collection: "att_month_locks" }
);

// One small document: the department list (admin-managed dropdown) and the two "still open" rule switches of the spec.
const settingsSchema = new Schema(
  {
    _id: { type: String, default: "settings" },
    departments: { type: [String], default: [] },
    shortLeaveMaxHours: { type: Number, default: 2, min: 0.5, max: 8 },
    compForAll: { type: Boolean, default: true },
    approverIds: { type: [Schema.Types.ObjectId], ref: "User", default: [] }, // empty = the default approval rules
  },
  { collection: "att_settings" }
);

// In-app notifications only (spec): the approver on a new request, the team member on the decision.
// The monthly salary the Admin types in during Month Close (one number per person per month).
const salarySchema = new Schema(
  { month: { type: String, required: true }, profileId: { ...ref("AttProfile"), required: true }, amount: { type: Number, required: true, min: 0 }, updatedByName: { type: String, default: "" } },
  { timestamps: true, collection: "att_salaries" }
);
salarySchema.index({ month: 1, profileId: 1 }, { unique: true });

const noticeSchema = new Schema(
  {
    userId: { ...ref("User"), required: true },
    title: { type: String, required: true },
    body: { type: String, default: "" },
    link: { type: String, default: "" },
    read: { type: Boolean, default: false },
  },
  { timestamps: { createdAt: true, updatedAt: false }, collection: "att_notices" }
);
noticeSchema.index({ userId: 1, read: 1, createdAt: -1 });

const m = (name, schema) => mongoose.models[name] || mongoose.model(name, schema);
export const AttProfile = m("AttProfile", profileSchema);
export const AttTimeline = m("AttTimeline", timelineSchema);
export const AttAssignment = m("AttAssignment", assignmentSchema);
export const AttDay = m("AttDay", daySchema);
export const AttLeave = m("AttLeave", leaveSchema);
export const AttHoliday = m("AttHoliday", holidaySchema);
export const AttLock = m("AttLock", lockSchema);
export const AttSettings = m("AttSettings", settingsSchema);
export const AttNotice = m("AttNotice", noticeSchema);
export const AttSalary = m("AttSalary", salarySchema);

export const STARTER_DEPARTMENTS = ["CRE - Support", "CSE - Support", "Sales", "Admin", "Accounts", "Social Media", "Content", "Video", "DM - Intern", "MSSP", "Technical Support", "Mentors & Advisors"];
// From the "Starter Timelines" table of the spec. "Set Days" is the template for people who work chosen days only.
export const STARTER_TIMELINES = [
  { name: "Standard Day", startTime: "09:30", endTime: "18:30", workingDays: [1, 2, 3, 4, 5, 6], allowanceApplies: true },
  { name: "Late Shift", startTime: "12:30", endTime: "21:30", workingDays: [1, 2, 3, 4, 5, 6], allowanceApplies: true },
  { name: "10 to 7:30", startTime: "10:00", endTime: "19:30", workingDays: [1, 2, 3, 4, 5, 6], allowanceApplies: true },
  { name: "10:30 to 8:30", startTime: "10:30", endTime: "20:30", workingDays: [1, 2, 3, 4, 5, 6], allowanceApplies: true },
  { name: "Half Shift", startTime: "09:30", endTime: "15:30", workingDays: [1, 2, 3, 4, 5, 6], allowanceApplies: false },
  { name: "Set Days (Mon + Sat)", startTime: "10:00", endTime: "18:00", workingDays: [1, 6], allowanceApplies: false },
  { name: "Set Days (Fri)", startTime: "10:00", endTime: "18:00", workingDays: [5], allowanceApplies: false },
];

// Idempotent: runs at start-up. Creates the settings document and the starter Timelines only when there are none yet.
export async function ensureDefaults() {
  await AttSettings.updateOne({ _id: "settings" }, { $setOnInsert: { departments: STARTER_DEPARTMENTS } }, { upsert: true });
  if ((await AttTimeline.estimatedDocumentCount()) === 0) await AttTimeline.insertMany(STARTER_TIMELINES).catch(() => {});
}
export async function getSettings() {
  const s = await AttSettings.findById("settings").lean();
  return { departments: s?.departments || STARTER_DEPARTMENTS, shortLeaveMaxHours: s?.shortLeaveMaxHours ?? 2, compForAll: s?.compForAll ?? true, approverIds: (s?.approverIds || []).map(String) };
}
