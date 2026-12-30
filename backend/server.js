import "dotenv/config";
import express from "express";
import cors from "cors";
import compression from "compression";
import mongoose from "mongoose";
import cron from "node-cron";

import doerRoutes from "./routes/doers.js";
import taskRoutes from "./routes/tasks.js";
import masterRoutes from "./routes/master.js";
import consolidatedRoutes from "./routes/consolidated.js";
import submissionRoutes from "./routes/submissions.js";
import settingsRoutes from "./routes/settings.js";
import reminderRoutes from "./routes/reminders.js";
import authRoutes from "./routes/auth.js";
import userRoutes from "./routes/users.js";
import adminRoutes from "./routes/admin.js";
import companyRoutes, { requireCompanyViewer } from "./routes/company.js";
import { setDisabledApps } from "./utils/access.js";
import notificationRoutes from "./routes/notifications.js";
import chatbotRoutes from "./routes/chatbot.js";
import messageRoutes from "./routes/messages.js";
import workshopRoutes from "./routes/workshops.js";
import ticketRoutes from "./routes/tickets.js";
import helpSlipRoutes from "./routes/helpSlips.js";
import slackRoutes from "./routes/slack.js";
import orders from "./orders/index.js";
import atwaaOrders from "./orders/brands.js";
import wholesaleOrders from "./orders/wholesale.js";
import certificates from "./certificates/index.js";
import emi from "./emi/index.js";
import leadfms from "./leadfms/index.js";
import salesfms from "./salesfms/index.js";
import attendance from "./attendance/index.js";
import neworder from "./neworder/index.js";
import * as quizcert from "./quizcert/index.js";
import razorpaySlackRoutes from "./routes/razorpaySlack.js";
import { syncOrdersTeam } from "./utils/ordersTeam.js";
import { syncEmiTeam } from "./utils/emiTeam.js";
import { runTicketReminders, inReminderWindow } from "./utils/ticketReminders.js";
import { runSlipReminders } from "./utils/slipReminders.js";
import { getSettings } from "./models/Settings.js";
import { sendDailyReminders } from "./utils/sendDailyReminders.js";
import { requireAuth, requireAdmin, requireApp, requireCertAdmin } from "./middleware/auth.js";
import TaskInstance from "./models/TaskInstance.js";
import User from "./models/User.js";
import { TRACKING_START } from "./utils/trackingStart.js";
import { migrateTaskTimes, generateAllUpcoming } from "./utils/generateOccurrences.js";
import WorkshopCounter from "./models/WorkshopCounter.js";
import { clearAuthCache } from "./middleware/auth.js";

// Help Tickets became its own app AFTER accounts were created with an
// explicit apps list (e.g. ["reminder","workshop"]), which would lock
// everyone out of it. Runs exactly once per database (guarded by a marker
// document): gives every existing account the Help Tickets app. After that
// an admin can switch it on/off per person on the Users page and it sticks.
async function grantTicketsAccessOnce() {
  const prev = await WorkshopCounter.findOneAndUpdate(
    { _id: "migration:tickets-access" },
    { $setOnInsert: { seq: 1 } },
    { upsert: true, new: false }
  );
  if (prev) return; // already done on an earlier start
  const r = await User.updateMany({ apps: { $type: "array" } }, { $addToSet: { apps: "tickets" } });
  clearAuthCache();
  console.log(`[migration] Granted Help Tickets access to ${r.modifiedCount} existing account(s)`);
}

// TaskInstance.status is computed once, on save (see the model's pre-save
// hook) — a row created weeks ago with nobody having touched it since
// stays "Pending" in the database forever, even once its due date is long
// past, because nothing re-saves it to trigger the recompute. Left alone,
// that means the Delayed/Pending breakdown (and anything that filters by
// status) slowly drifts out of sync with reality. This sweeps the whole
// collection for exactly that case — due, not done, still marked
// Pending — and flips it to Delayed directly with an update, without
// loading each document into memory. Cheap (one indexed query) and safe to
// run as often as we like since it's a no-op once everything's caught up.
async function refreshOverdueStatuses() {
  const result = await TaskInstance.updateMany(
    { status: "Pending", actual: null, planned: { $lt: new Date() } },
    { $set: { status: "Delayed" } }
  );
  if (result.modifiedCount > 0) {
    console.log(`[status-sweep] Marked ${result.modifiedCount} overdue task(s) as Delayed`);
  }
}

// Free-tier hosts (Render) put the server to sleep after ~15 minutes with
// no traffic, and the first request afterwards can take 30-50 seconds —
// that, more than any query, is what makes the site feel slow "first thing
// in the morning". Render sets RENDER_EXTERNAL_URL automatically; when it's
// present the server pings its own public /api/health every 10 minutes so
// it never idles out. Set KEEP_ALIVE=0 to turn this off (e.g. on a paid
// always-on plan where it's not needed).
function startKeepAlive() {
  const url = process.env.RENDER_EXTERNAL_URL;
  if (!url || process.env.KEEP_ALIVE === "0") return;
  setInterval(() => {
    fetch(`${url.replace(/\/$/, "")}/api/health`).catch(() => {});
  }, 10 * 60 * 1000).unref();
  console.log("[keep-alive] Self-ping enabled");
}

// Memory log: one line every 5 minutes ("[mem] rss 310MB heap 180MB/240MB ..."). If the instance ever restarts again
// (Render "Exited with status 134" = out of memory), the lines before it show how fast memory was growing.
function startMemLog() {
  const mb = (n) => Math.round(n / 1048576);
  setInterval(() => {
    const m = process.memoryUsage();
    console.log(`[mem] rss ${mb(m.rss)}MB heap ${mb(m.heapUsed)}MB/${mb(m.heapTotal)}MB external ${mb(m.external)}MB up ${Math.round(process.uptime() / 60)}min`);
  }, 5 * 60 * 1000).unref();
}

const app = express();

// In production, Render (backend) and Vercel (frontend) live on different
// domains, so the browser needs an explicit CORS allow-list. Set
// FRONTEND_URL in Render's environment variables to your Vercel URL(s),
// comma-separated (e.g. prod + preview). Trailing slashes are ignored.
// Any https://*.vercel.app origin is also allowed unless you set
// ALLOW_VERCEL_PREVIEWS=0. With no FRONTEND_URL set, all origins are allowed.
const normalizeOrigin = (s) => s.trim().replace(/\/+$/, "").toLowerCase();
const allowedOrigins = process.env.FRONTEND_URL
  ? process.env.FRONTEND_URL.split(",").map(normalizeOrigin).filter(Boolean)
  : null;
const allowVercel = process.env.ALLOW_VERCEL_PREVIEWS !== "0";

const corsOptions = {
  origin: (origin, cb) => {
    if (!origin || !allowedOrigins) return cb(null, true); // curl, server-to-server, local dev
    const o = normalizeOrigin(origin);
    if (allowedOrigins.includes(o)) return cb(null, true);
    if (allowVercel) {
      try {
        if (new URL(o).hostname.endsWith(".vercel.app")) return cb(null, true);
      } catch {}
    }
    console.warn(`[cors] blocked origin: ${origin} (allowed: ${allowedOrigins.join(", ")})`);
    return cb(null, false); // no CORS headers, no thrown error
  },
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization"],
  maxAge: 7200, // let the browser remember the preflight: without this EVERY api call is two round trips (OPTIONS, then the call)
};

app.use(cors(corsOptions)); // also answers OPTIONS preflight
// Slack button clicks + external cron hook. Must be mounted BEFORE express.json():
// Slack signs the raw body, which the router reads itself. Auth is the Slack
// signature / cron secret, not a login token.
app.use("/api/slack", slackRoutes);
// Proof screenshots arrive as (client-resized) data URLs, so allow more than the 100kb default.
// The raw body is kept for the Shopify webhook only: its signature is computed over the exact bytes.
// The same goes for the Razorpay payment webhooks of Lead FMS / Sales FMS (/api/lead-fms/intake, /api/sales-fms/intake).
const RAW_BODY_PATHS = ["/api/orders/webhook/shopify", "/api/orders-atwaa/webhook/shopify", "/api/orders-wholesale/webhook/shopify", "/api/lead-fms/intake", "/api/sales-fms/intake", "/api/razorpay-slack"];
const keepRaw = (req, res, buf) => { if (RAW_BODY_PATHS.some((p) => req.originalUrl.startsWith(p))) req.rawBody = buf; };
const jsonBody = express.json({ limit: "3mb", verify: keepRaw });
// Lead FMS / Sales FMS post big lists (bulk assign / delete, pasted attendance), so they get the roomier limit they always had.
const fmsBody = express.json({ limit: "10mb", verify: keepRaw });
// EMI Manager's bulk student import posts a big JSON body, so it gets a roomier limit (and only after sign-in, see its mount below).
app.use((req, res, next) => {
  const u = req.originalUrl;
  if (u.startsWith("/api/emi")) return next();
  return (u.startsWith("/api/lead-fms") || u.startsWith("/api/sales-fms") ? fmsBody : jsonBody)(req, res, next);
});
// Gzip every response — the Master and Submission Log pages return
// hundreds-to-thousands of JSON rows and the CSV exports are much larger
// still; compressing those cuts transfer time noticeably, especially for
// people on slower connections.
app.use(compression({ threshold: 1024 }));

app.use("/api/auth", authRoutes);
app.use("/api/razorpay-slack", razorpaySlackRoutes); // Razorpay payments -> Slack, checked by signature
app.use("/api/quiz-certificates/intake", quizcert.publicRouter); // secret-protected, called by the Google Sheet
app.use("/api/quiz-certificates", requireAuth, requireApp("certificates"), requireCertAdmin, quizcert.router);
app.get("/api/health", (req, res) => res.json({ ok: true }));

// Everything below requires a signed-in user. Doers/Tasks/Master/
// Consolidated/Submissions are "member" level — day-to-day work, no
// requireAdmin here (individual delete routes add their own admin check
// inside each file). Settings, Reminders (the email job), and Users are
// admin-only in full, since they affect the whole system or other
// people's accounts.
app.use("/api/doers", requireAuth, requireApp("reminder"), doerRoutes);
app.use("/api/tasks", requireAuth, requireApp("reminder"), taskRoutes);
app.use("/api/master", requireAuth, requireApp("reminder"), masterRoutes);
app.use("/api/consolidated", requireAuth, requireApp("reminder"), consolidatedRoutes);
app.use("/api/submissions", requireAuth, requireApp("reminder"), submissionRoutes);
app.use("/api/settings", requireAuth, requireAdmin, settingsRoutes);
app.use("/api/reminders", requireAuth, requireAdmin, reminderRoutes);
app.use("/api/users", requireAuth, requireAdmin, userRoutes);
app.use("/api/admin", requireAuth, requireAdmin, adminRoutes);
app.use("/api/company", requireAuth, requireCompanyViewer, companyRoutes); // hub: company-wide Team Performance (managers only)
app.use("/api/notifications", requireAuth, requireAdmin, notificationRoutes);
// Member-level, like Doers/Tasks/Master — every signed-in person can ask
// MySoul Assistant questions, the route itself scopes the data snapshot to their role.
app.use("/api/chatbot", requireAuth, requireApp("reminder"), chatbotRoutes);
// Member-level too — anyone signed in can DM anyone else. The one
// exception is posting a Doer-list broadcast, which the router itself
// gates behind requireAdmin (see routes/messages.js).
app.use("/api/messages", requireAuth, requireApp("reminder"), messageRoutes);
// Help Tickets — its own app ("tickets" access, separate from the Reminder
// List). Member-level: any doer can raise one to any other doer.
// Who may see a given ticket is enforced inside the router: only the doer
// it is assigned to, the doer who raised it, and admins.
app.use("/api/tickets", requireAuth, requireApp("tickets"), ticketRoutes);
// Help Slip — the 9th app ("helpslip" access). Same flow as Help Tickets on its own collection, with Slack posts going to
// its own channel (SLACK_HELPSLIP_WEBHOOK_URL). Who may see a given slip is enforced inside the router: only the doer it
// is raised to, the doer who submitted it, and admins.
app.use("/api/help-slips", requireAuth, requireApp("helpslip"), helpSlipRoutes);
// Workshop PMS sub-site. Member-level (anyone signed in can submit a workshop
// request and complete their own tasks); approving, rejecting, deleting,
// templates and the Launch Verification hand-off are admin-only inside the
// router itself.
app.use("/api/workshops", requireAuth, requireApp("workshop"), workshopRoutes);
// Order Analytics — the 4th app, living in ./orders (its own folder + its own
// database, so nothing collides with the other apps). Everyone people use goes
// through the hub's own login + the "orders" app check; the few public entry
// points (Sheet/Shopify webhooks, cron trigger, Shopify approval callback) carry
// their own secret or signature instead. Admins see everything inside it; other
// people see the desk team(s) (Confirmation / Dispatch) set on the Users page.
// Slow-request log for Order Analytics: look for "[slow]" lines in the host logs to see which call is the slow one.
app.use(["/api/orders", "/api/orders-atwaa", "/api/orders-wholesale"], (req, res, next) => {
  const t = Date.now();
  res.on("finish", () => { const ms = Date.now() - t; if (ms > 700) console.log(`[slow] ${req.method} ${req.originalUrl.split("?")[0]} ${res.statusCode} ${ms}ms`); });
  next();
});
app.use("/api/orders", orders.publicRouter);
app.use("/api/orders", requireAuth, requireApp("orders"), orders.router);
// Atwaa Orders: the same Order Analytics code as a second, separate copy (own empty database, own settings, own integrations),
// shown as the "Atwaa Orders" tab next to "MySoulOrders". See orders/brands.js. ATWAA_ORDERS=0 switches it off.
if (atwaaOrders.enabled()) {
  app.use("/api/orders-atwaa", (req, res, next) => atwaaOrders.publicRouter(req, res, next));
  app.use("/api/orders-atwaa", requireAuth, requireApp("orders"), (req, res, next) => atwaaOrders.router(req, res, next));
}
// Wholesale: a third copy of the same code (own database) whose orders come from the Wholesale Google Sheet; its sidebar is small
// (Overview, Shopify desk with the Dispatch queue only, Customers). See orders/wholesale.js. WHOLESALE_ORDERS=0 switches it off.
if (wholesaleOrders.enabled()) {
  app.use("/api/orders-wholesale", (req, res, next) => wholesaleOrders.publicRouter(req, res, next));
  app.use("/api/orders-wholesale", requireAuth, requireApp("orders"), (req, res, next) => wholesaleOrders.router(req, res, next));
}
// Certificate Studio — the 5th app, living in ./certificates (data in cert_* collections of the hub's own database).
// Uses the hub's login. Hub admins are Certificate Studio admins (templates, team-wide edits, change-request approvals);
// everyone else who was given the app is a coordinator (issue + download certificates, request changes).
app.use("/api/certificates", requireAuth, requireApp("certificates"), certificates.router);
// EMI Manager — the 6th app, living in ./emi (fee + EMI tracking for the high-ticket programs). Uses the hub's login; its data is on its OWN
// connection (EMI_MONGO_URI, or the EMI_DB_NAME database on the hub's cluster) in the emi_* collections. Hub admins are EMI admins; everyone
// else has the EMI role picked on the Users page (Manager / CRM / Viewer).
app.use("/api/emi", requireAuth, requireApp("emi"), express.json({ limit: "10mb" }), emi.router);
// Lead FMS and Sales FMS — the 7th and 8th apps, living in ./leadfms and ./salesfms. Each keeps its data on its OWN connection (LEADFMS_MONGO_URI /
// SALESFMS_MONGO_URI, or the mysoul_leadfms / mysoul_salesfms database on the hub's cluster). People are the hub's accounts: a hub admin
// (or anyone given the "admin" role of the app on the Users page) runs the app, everyone else is a caller who sees only their own leads.
// The public entry points (Google Sheet ping, Razorpay webhook) carry their own secret and must stay above the login.
app.use("/api/lead-fms/intake", leadfms.publicRouter);
app.use("/api/sales-fms/intake", salesfms.publicRouter);
app.use("/api/lead-fms", requireAuth, requireApp("leadfms"), leadfms.router);
app.use("/api/sales-fms", requireAuth, requireApp("salesfms"), salesfms.router);
// Attendance — the 10th app, living in ./attendance (replaces the Attendance Sheet tab). Uses the hub's login; data in att_* collections of the hub's own
// database. Hub admins are the Attendance Admin; "Coordinator" / "Team Leader" are picked per person on the Users page; everyone else is a team member.
app.use("/api/attendance", requireAuth, requireApp("attendance"), attendance.router);
// New Order FMS — the 11th app, living in ./neworder (replaces the workflow tabs of the "New Order FMS" sheet). Data: nofms_* collections.
app.use("/api/new-order", requireAuth, requireApp("neworder"), neworder.router);

const PORT = process.env.PORT || 5000;
const MONGO_URI = process.env.MONGO_URI || "mongodb://127.0.0.1:27017/reminder_list";

// Equivalent of the original's time-based trigger (createTrigger/setTrigger):
// checked once an hour, fires the daily "tasks due tomorrow" email once the
// current hour matches Settings.reminderHour, and only once per calendar
// day (guarded by lastReminderSentOn) so a server restart within that hour
// can't double-send.
//
// Caveat worth knowing on Render's free tier: the service spins down when
// idle, so this only fires reliably while the service happens to be awake
// at the top of that hour. An external scheduler (e.g. Render Cron Jobs,
// or a service like cron-job.org) hitting POST /api/reminders/send-daily
// directly is more reliable than relying on this in-process check alone.
cron.schedule("0 * * * *", async () => {
  try {
    const settings = await getSettings();
    if (!settings.remindersEnabled) return;
    const now = new Date();
    if (now.getHours() !== settings.reminderHour) return;
    const today = now.toISOString().slice(0, 10);
    if (settings.lastReminderSentOn === today) return;

    const result = await sendDailyReminders();
    settings.lastReminderSentOn = today;
    await settings.save();
    console.log(`[reminders] Sent daily reminders: ${result.emailed}/${result.doersChecked} doers emailed`);
  } catch (err) {
    console.error("[reminders] Daily reminder cron failed:", err.message);
  }
});

// Runs on the same hourly tick as the reminder check above — keeps the
// Delayed/Pending breakdown accurate throughout the day without needing
// its own separate schedule.
cron.schedule("0 * * * *", () => {
  refreshOverdueStatuses().catch((err) => console.error("[status-sweep] failed:", err.message));
});

// Help Ticket reminders -> Slack: every 30 min (IST), inside 09:00-21:00.
// Each reminder is claimed atomically per ticket, so running often is safe:
// "due tomorrow" goes out once, "overdue" once per day. Also runs shortly
// after boot to catch up if the free-tier server was asleep.
async function ticketReminderTick() {
  if (!inReminderWindow()) return;
  try { await runTicketReminders(); } catch (err) { console.error("[ticket-reminders] failed:", err.message); }
  // Help Slip reminders go to their own channel, on the same schedule. A failure in one never blocks the other.
  try { await runSlipReminders(); } catch (err) { console.error("[slip-reminders] failed:", err.message); }
}
cron.schedule("*/30 * * * *", ticketReminderTick, { timezone: "Asia/Kolkata" });

mongoose
  .connect(MONGO_URI, {
    // Default is 30s — on a slow/cold DB (e.g. a paused Atlas free-tier
    // cluster) that meant the very first request after a while could sit
    // for half a minute before even failing. 10s still comfortably covers
    // a normal connect, and fails fast enough to show a real error instead
    // of the frontend just spinning.
    serverSelectionTimeoutMS: 10_000,
  })
  .then(() => {
    console.log("MongoDB connected");
    grantTicketsAccessOnce().catch((err) => console.error("[migration] tickets access failed:", err.message));
    // Nothing may sit past the Schedule Horizon: drop unfinished rows beyond it.
    // Apps an admin switched off for everyone (Admin Settings > Apps) are enforced from the first request.
    getSettings().then((st) => setDisabledApps(st.appsDisabled)).catch((err) => console.error("[apps] could not load the on/off switches:", err.message));
    getSettings()
      .then((st) => st.scheduleHorizon && TaskInstance.deleteMany({ planned: { $gte: new Date(new Date(st.scheduleHorizon).getTime() + 24 * 3600 * 1000) }, actual: null }))
      .then((r) => r && r.deletedCount && console.log(`[horizon] removed ${r.deletedCount} unfinished row(s) past the Schedule Horizon`))
      .catch((err) => console.error("[horizon] cleanup failed:", err.message));
    // One-time-style cleanup (safe to repeat): drop unfinished Master rows planned before the
    // tracking start date so they can never show as Delayed. Finished rows are kept as history
    // (they are hidden from the Dashboard/Master by the date floor anyway).
    TaskInstance.deleteMany({ planned: { $lt: TRACKING_START }, actual: null })
      .then((r) => r.deletedCount && console.log(`[tracking-start] removed ${r.deletedCount} unfinished row(s) before ${TRACKING_START.toISOString()}`))
      .catch((err) => console.error("[tracking-start] cleanup failed:", err.message))
      .finally(() => refreshOverdueStatuses().catch((err) => console.error("[status-sweep] failed:", err.message)));
    // Move existing tasks to start 09:00 / due 23:59 (once), then rebuild their rows.
    migrateTaskTimes()
      .then((r) => (r.migrated ? (console.log(`[times] ${r.migrated} task(s) moved to 09:00 start / 23:59 due`), generateAllUpcoming()) : null))
      .then((g) => g && console.log(`[times] regenerated ${g.created} Master row(s)`))
      .catch((err) => console.error("[times] migration failed:", err.message));
    app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
    startKeepAlive();
    startMemLog();
    setTimeout(ticketReminderTick, 30_000).unref();
    // Order Analytics: mirror who is on its desks, then start its background jobs
    // (sheet / Shopify / Shipway sync, follow-up timers). ORDERS_SYNC=0 switches the jobs off (e.g. a second instance).
    certificates.checkImages();
    syncOrdersTeam({ delayMs: 3_000 });
    if (process.env.ORDERS_SYNC !== "0") orders.start();
    if (atwaaOrders.enabled() && process.env.ORDERS_SYNC !== "0") atwaaOrders.start(); // jobs stay off until ATWAA_SYNC=1
    if (wholesaleOrders.enabled() && process.env.ORDERS_SYNC !== "0") wholesaleOrders.start(); // reads the Wholesale sheet unless WHOLESALE_SYNC=0
    // EMI Manager: mirror who may use it, then make sure its indexes exist and start its Google Sheet backup scheduler.
    // EMI_SYNC=0 switches the scheduler off on a second instance.
    syncEmiTeam({ delayMs: 4_000 });
    if (process.env.EMI_SYNC !== "0") emi.start();
    // Lead FMS / Sales FMS background jobs (sheet import + write-back every minute, daily share, WhatsApp retries, nightly snapshot,
    // revenue dashboard refresh). LEADFMS_SYNC=0 / SALESFMS_SYNC=0 switch them off (e.g. on a second instance).
    if (process.env.LEADFMS_SYNC !== "0") leadfms.start();
    if (process.env.SALESFMS_SYNC !== "0") salesfms.start();
    // Attendance: seed the department list + starter Work Timelines (only when there are none yet).
    attendance.start();
    // New Order FMS: pulls new bookings from the sheet every minute. NEWORDER_SYNC=0 switches it off (e.g. on a second instance).
    if (process.env.NEWORDER_SYNC !== "0") neworder.start();
  })
  .catch((err) => {
    console.error("MongoDB connection error:", err.message);
    process.exit(1);
  });
