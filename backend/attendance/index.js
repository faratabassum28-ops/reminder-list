// Attendance, running INSIDE the Reminder List backend (one server, one deploy, one login) — the 10th app.
// Replaces the "Attendance Sheet" tab of the NAMITA - Checklist workbook. Mounted by ../server.js:
//   app.use("/api/attendance", requireAuth, requireApp("attendance"), attendance.router)
//
// Who does what (managed on the hub's Users page: tick "Attendance", then pick Coordinator and / or Team Leader):
//   Admin        hub admins: team members, Work Timelines, company holidays, Lock Month, Download Salary Sheet
//   Coordinator  marks the daily grid, adds a leave for someone, and (at launch) approves every Leave Request
//   Team Leader  approves the leave of the people whose "approver" they are
//   Team member  raises / cancels their own leave, sees their own month and allowance balance
//
// Data: att_* collections of the hub's own database. Rules (pure, unit-tested): ./rules.js. Spec: "MySoul Attendance App — Build Spec".
import router from "./routes.js";
import { ensureDefaults } from "./models.js";

// Seeds the department list and the starter Work Timelines (only when there are none). Safe to run on every start.
async function start() {
  try { await ensureDefaults(); } catch (e) { console.error("[attendance] could not seed defaults:", e.message); }
}

export default { router, start };
