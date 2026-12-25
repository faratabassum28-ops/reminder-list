import mongoose from "mongoose";
import { db } from "../db.js";

// Lead FMS data — replaces the Google-Sheet lead tracker.
// People are NOT stored here: callers and admins are User accounts (see models/User.js).

const { Schema } = mongoose;

// One follow-up call: planned time, when it was actually done, the outcome, a note.
const Fu = new Schema(
  { skipped: Boolean, planned: Date, actual: Date, status: String, note: String, callbackAt: Date, dueBy: Date }, // dueBy = a later deadline than `planned` (Tarot Mastery Retreat window)
  { _id: false }
);

// One line of a lead's story: how it came in, who it was assigned to (and how), attendance, edits.
// Calls are NOT stored here — they come from the Activity collection, which keeps every update forever.
const Trail = new Schema({ at: Date, type: String, text: String, by: String }, { _id: false });

const LeadSchema = new Schema(
  {
    key: { type: String, unique: true }, // one lead = one REGISTRATION. First registration: the phone number; a later one by the same person: "<phone>#<timestamp>"
    ts: Date, // when the lead came in
    sheetSeenTs: Date, // the newest sheet row (Timestamp) already applied to this lead: a LATER row for the same phone = the person enquired again
    name: String,
    email: String,
    emailKey: { type: String, index: true }, // trimmed + lower-cased email: the sheet import / attendance match leads by it too
    phone: String,
    phone10: { type: String, index: true }, // last 10 digits: matches 98xxxxxxxx and 9198xxxxxxxx
    utwDate: String,
    workshop: { type: String, index: true }, // typed in the sheet's "Workshop Name" column
    assignedTo: { type: String, index: true }, // caller name (Lead Qualification)
    assignedBy: String, // how assignedTo was set: "auto" (Settings) | "sheet" (Assigned To column) | "manual" (an admin)
    assignedAt: Date,
    d1By: String, d2By: String, d3By: String, // how d1Assigned / d2Assigned / d3Assigned were set ("auto" | "manual" | "paste")
    trail: [Trail],
    d1Assigned: String, // optional separate caller for the Day 1 follow-ups
    d2Assigned: String, // ... and Day 2
    d3Assigned: String, // ... and Day 3 (3-day workshops)
    locked: Boolean, // manually assigned: a sheet re-import never changes the caller
    level: String,
    profession: String,
    city: String,
    webReg: String,
    // Razorpay: set when a captured payment is matched to (or creates) this lead
    paid: { type: Boolean, index: true },
    paidAt: Date,
    paidAmount: Number, // total in rupees across all payments
    payIds: [String], // Razorpay payment ids already counted (makes re-delivered webhooks harmless)
    payMethod: String,
    bookingRefs: [String], // booking-sheet rows already applied to this lead (a row is never applied twice)
    nameGuess: Boolean, // the name was guessed from the email — a later event with the real name replaces it
    // AiSensy: the "we just connected" WhatsApp is sent once per lead
    waWelcomeAt: Date,
    waD2At: Date, // Day 2 call connected -> "Day 3 is live" WhatsApp: sent once per lead
    tmrClearedAt: Date, // admin removed this TMR lead's pending follow-up calls (FU2+): the auto re-open jobs must leave it alone
    waTmrAt: Date, // Tarot Mastery Retreat lead call connected -> invitation WhatsApp (ut_tmr_inv_ft_01): sent once per lead
    waD1At: Date, // Day 1 call connected -> "Day 2 invitation + replay" WhatsApp: sent once per lead, tracked separately from the welcome
    waLink: String, // the sheet's "WhatsApp Link" for THIS lead (group / community link) — used as template variable {{4}}
    callStatus: String, msgSent: String, // written back to the sheet's "Call Status" / "Msg Sent" columns
    waPendingAt: { type: Date, index: true }, // a welcome is due but not delivered yet (the background job retries it for 24 h)
    waTries: Number, waTriedAt: Date, // failed attempts so far, and when the last one was
    day1: Boolean, // attended Day 1
    day2: Boolean,
    day3: Boolean, // only for workshops that run 3 days (Settings -> Workshops)
    fus: [Fu], // Lead Qualification follow-ups 1..3
    d1Fus: [Fu], // Day 1 attendee follow-ups
    d2Fus: [Fu], // Day 2 attendee follow-ups
    d3Fus: [Fu], // Day 3 attendee follow-ups
    source: String, // sheet | manual | sheet-import | booking | razorpay
    sheetDirty: { type: Boolean, index: true }, // Level / Profession / City changed in the app and not yet written back to the Google Sheet
  },
  { timestamps: true }
);
LeadSchema.index({ ts: -1 });
// a caller's own list is "assigned to me (any stage), newest first" — keep it off a full collection scan
LeadSchema.index({ assignedTo: 1, ts: -1 });
LeadSchema.index({ d1Assigned: 1 });
LeadSchema.index({ d2Assigned: 1 });
LeadSchema.index({ d3Assigned: 1 });

// Change counter for the cached GET /leads response (see routes/leads.js): any write to the leads
// collection bumps it, so the next request after a change always reads fresh data.
let leadsVersion = 0;
export const getLeadsVersion = () => leadsVersion;
const bumpLeads = () => { leadsVersion++; };
LeadSchema.post("save", bumpLeads);
LeadSchema.post("insertMany", bumpLeads);
LeadSchema.post("bulkWrite", bumpLeads);
for (const op of ["updateOne", "updateMany", "deleteOne", "deleteMany", "findOneAndUpdate", "findOneAndDelete", "findOneAndReplace", "replaceOne"]) LeadSchema.post(op, bumpLeads);
LeadSchema.pre("save", function () {
  if (this.phone) this.phone10 = this.phone.replace(/\D/g, "").slice(-10);
  this.emailKey = (this.email || "").trim().toLowerCase();
});

export const Lead = db().model("Lead", LeadSchema, "leads");

// Leads an admin deleted (wrong entry, test, duplicate). The Google Sheet still has their rows, so the import reads this and
// does not bring them back. all = no other registration of this number was left: every row up to `at` is ignored.
export const LeadDeleted = db().model(
  "Deleted",
  new Schema({ phone10: { type: String, index: true }, ts: Date, all: Boolean, at: Date, by: String, name: String }),
  "deleted"
);

// One row per Razorpay payment (payment.captured and payment_link.paid for the same payment merge into one row).
export const LeadPayment = db().model(
  "Payment",
  new Schema(
    {
      paymentId: { type: String, unique: true },
      events: [String], // which webhook events delivered this payment
      orderId: String, linkId: String,
      amount: Number, currency: String, method: String, status: String,
      name: String, nameGuess: Boolean, email: String, phone: String,
      description: String, workshop: String, notes: Object,
      paidAt: { type: Date, index: true },
      leadKey: String, // the lead this payment was attached to
      outcome: String, // "created" (new lead) | "matched" (existing lead) | "no-contact" (no phone / email to match on)
    },
    { timestamps: true }
  ),
  "payments"
);

// One row per booking of the "New Order FMS" sheet (after it was connected) — the "New Bookings" page. A booking by someone who is
// already a lead is listed too (outcome "matched"); a brand-new person is outcome "created". ref = "<timestamp ms>:<last 10 digits>".
export const LeadBooking = db().model(
  "Booking",
  new Schema(
    {
      ref: { type: String, unique: true },
      ts: { type: Date, index: true }, // when the booking was made (the sheet's Timestamp)
      name: String, email: String, phone: String, program: String, amount: Number, via: String,
      leadKey: String, // the lead it became / was attached to
      outcome: String, // "created" | "matched"
    },
    { timestamps: true }
  ),
  "bookings"
);

// Every WhatsApp (AiSensy) message the site tried to send: sent, failed or skipped — so nothing fails silently.
export const WaMessage = db().model(
  "WaMessage",
  new Schema({
    at: { type: Date, index: true }, kind: String, // "welcome" | "test"
    leadId: String, leadKey: String, name: String, phone: String,
    status: String, // "sent" | "failed" | "skipped"
    error: String, response: String, params: [String], campaign: String, by: String,
  }),
  "wamessages"
);

// Every status update, kept forever (call history / reports).
export const LeadActivity = db().model(
  "Activity",
  new Schema({
    key: String, name: String, caller: String, step: Number, status: String, note: String,
    at: { type: Date, index: true }, delayMs: Number, stage: String, by: String, demo: Boolean,
  }),
  "activities"
);

export const LeadConfig = db().model(
  "Config",
  new Schema({ _id: String, v: Object }),
  "configs"
);

// One row per "Import from sheet" (manual click, or an automatic run that actually changed something).
export const LeadImportLog = db().model(
  "ImportLog",
  new Schema({
    at: { type: Date, index: true }, by: String, byEmail: String, trigger: String, // "manual" | "auto"
    added: Number, updated: Number, byEmailMatched: Number, rows: Number, ok: Boolean, error: String, note: String,
  }),
  "importlogs"
);

// Nightly copy of the Daily Board, saved forever.
export const LeadSnapshot = db().model(
  "Snapshot",
  new Schema({ date: { type: String, unique: true }, data: Object }),
  "snapshots"
);
