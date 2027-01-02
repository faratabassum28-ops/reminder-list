import mongoose from "mongoose";

const logSchema = new mongoose.Schema(
  { at: Date, by: String, step: String, status: String, note: String, due: Date, next: Date, checks: [String], src: String },
  { _id: false }
);

// One person inside one workflow (what used to be one row of one FMS tab). Collection: nofms_records.
const recordSchema = new mongoose.Schema(
  {
    pipeline: { type: String, required: true, index: true },
    code: { type: String, required: true, unique: true }, // NO-0001, DPR-0001 ...
    dedupeKey: { type: String, unique: true, sparse: true }, // stops the same booking being added twice
    ts: { type: Date, required: true },
    name: { type: String, default: "" }, email: { type: String, default: "", lowercase: true, trim: true }, phone: { type: String, default: "" },
    program: { type: String, default: "" }, amount: { type: Number, default: 0 }, paidThrough: { type: String, default: "" },
    screenshot: { type: String, default: "" }, referredBy: { type: String, default: "" }, notes: { type: String, default: "" },
    anchor: Date, // batch shifting: the date the student wants to join
    fromCode: String, // the record this one was moved / created from
    step: { type: String, required: true },
    due: { type: Date, index: true },
    state: { type: String, enum: ["open", "done", "moved", "failed"], default: "open", index: true },
    lastStatus: { type: String, default: "" },
    checks: [String],
    log: [logSchema],
    closedAt: Date,
  },
  { timestamps: true, optimisticConcurrency: true, collection: "nofms_records" }
);
recordSchema.index({ pipeline: 1, state: 1, due: 1 });

const configSchema = new mongoose.Schema({ _id: String, v: mongoose.Schema.Types.Mixed }, { collection: "nofms_config", minimize: false });

// Raw copy of the Google Sheet: one document per row of every tab.
const sheetRowSchema = new mongoose.Schema(
  { tab: String, row: Number, cells: [mongoose.Schema.Types.Mixed], emails: { type: [String], index: true }, phones: { type: [String], index: true } },
  { collection: "nofms_sheet_rows", versionKey: false }
);
sheetRowSchema.index({ tab: 1, row: 1 }, { unique: true });

export const NoSheetRow = mongoose.model("NoSheetRow", sheetRowSchema);
export const NoRecord = mongoose.model("NoRecord", recordSchema);
export const NoConfig = mongoose.model("NoConfig", configSchema);
