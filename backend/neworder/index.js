// New Order FMS, running INSIDE the Reminder List backend (one server, one deploy, one login) — the 11th app.
// Replaces the workflow tabs of the "New Order FMS" Google Sheet. Mounted by ../server.js:
//   app.use("/api/new-order", requireAuth, requireApp("neworder"), neworder.router)
// Workflows: ./pipelines.js · due-date rules: ./rules.js · step logic: ./engine.js · data: nofms_* collections of the hub's database.
import router from "./routes.js";
import { syncBookings } from "./sync.js";

let timer;
function start() {
  if (timer) return;
  let last = "";
  const tick = () => syncBookings().then(() => { last = ""; }).catch((e) => { if (e.message !== last) console.error("[neworder] booking sync:", e.message); last = e.message; });
  timer = setInterval(tick, 60_000);
  timer.unref();
  setTimeout(tick, 15_000).unref();
}

export default { router, start };
