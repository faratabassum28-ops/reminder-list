import mongoose from "mongoose";

// Help Slip — the 9th app. Same workflow as Help Tickets (one doer raises a
// query to another doer, tracked Open -> In Progress -> Resolved, Slack
// reminders with buttons) but it lives in its OWN collection and posts to its
// OWN Slack channel (#help-slip), so the two never mix.
//
// Fields mirror the "Help-Slip" form shown in Slack:
//   Submitted By, Department, Raised To, Query, 1st/2nd/3rd Best Solution
// plus the optional PC Accountable and Planned Resolution that drive the
// reminders.
//
// Visibility (enforced in routes/helpSlips.js, not just hidden in the UI):
//   - the doer it's raised TO sees it in their Inbox
//   - the doer who submitted it sees it under "Submitted by me"
//   - admins see everything on the "All Help Slips" page
// Nobody else can list or open it.
//
// Names are denormalized so a slip still reads correctly if a doer is later
// renamed or deleted.
const helpSlipSchema = new mongoose.Schema(
  {
    slipNo: { type: Number, required: true, unique: true },

    submittedBy: { type: mongoose.Schema.Types.ObjectId, ref: "Doer", default: null }, // null = typed name not in the Doer List
    raisedTo: { type: mongoose.Schema.Types.ObjectId, ref: "Doer", default: null }, // null = typed name not in the Doer List
    pcAccountable: { type: mongoose.Schema.Types.ObjectId, ref: "Doer", default: null },

    submittedByName: { type: String, default: "" },
    raisedToName: { type: String, default: "" },
    pcAccountableName: { type: String, default: "" },
    // The submitter's department at the time it was filed ("Customer Support").
    department: { type: String, trim: true, default: "" },

    // The signed-in account that actually submitted it (an admin can submit
    // on behalf of a doer).
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },

    query: { type: String, required: true, trim: true, maxlength: 4000 },
    // What the submitter thinks the best fixes are, in order of preference.
    solution1: { type: String, trim: true, maxlength: 1000, default: "" },
    solution2: { type: String, trim: true, maxlength: 1000, default: "" },
    solution3: { type: String, trim: true, maxlength: 1000, default: "" },

    plannedResolution: { type: Date, default: null },

    status: { type: String, enum: ["Open", "In Progress", "Resolved"], default: "Open" },
    resolutionNote: { type: String, trim: true, maxlength: 2000, default: "" },
    resolvedAt: { type: Date, default: null },

    // Slack reminder bookkeeping — makes every reminder exactly-once.
    //   dueSoonRemindedFor    : the plannedResolution (ISO) the "due tomorrow"
    //                           reminder was already sent for. Changing the
    //                           planned date re-arms it.
    //   lastOverdueReminderOn : IST calendar day (YYYY-MM-DD) of the last
    //                           overdue reminder, so it goes out once per day.
    dueSoonRemindedFor: { type: String, default: "" },
    lastOverdueReminderOn: { type: String, default: "" },

    // Where the last status change came from, e.g. "Slack (Dolly)".
    lastUpdatedVia: { type: String, default: "" },
  },
  { timestamps: true }
);

helpSlipSchema.index({ raisedTo: 1, status: 1, createdAt: -1 });
helpSlipSchema.index({ submittedBy: 1, createdAt: -1 });
helpSlipSchema.index({ createdAt: -1 });
helpSlipSchema.index({ status: 1, plannedResolution: 1 });

export default mongoose.model("HelpSlip", helpSlipSchema);
