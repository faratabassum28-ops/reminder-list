// Shared facts for the People & access screen: what each app is called, which roles it has, how people are grouped in its tab.
// Nothing here changes a role or a permission — it only describes the roles the apps already have (see backend/utils/access.js).

export const APPS = ["reminder", "workshop", "tickets", "orders", "certificates", "emi", "leadfms", "salesfms", "helpslip", "attendance", "neworder"];
export const APP_LABEL = { reminder: "Reminder List", workshop: "Workshop PMS", tickets: "Help Tickets", orders: "Order Analytics", certificates: "Certificate Studio", emi: "EMI Manager", leadfms: "Lead FMS", salesfms: "Sales FMS", helpslip: "Help Slip", attendance: "Attendance", neworder: "New Order FMS" };
// Everyone has these two: nothing to assign.
export const ON_FOR_ALL = ["tickets", "helpslip"];
export const ASSIGNABLE = APPS.filter((a) => !ON_FOR_ALL.includes(a));

export const EMI_ROLES = ["Admin", "Manager", "CRM", "Viewer"];
export const EMI_ROLE_HINT = { Admin: "Everything in EMI Manager, including users' batch access and backups", Manager: "Settings, imports, discounts, collections team", CRM: "Enrols students, records payments, logs calls", Viewer: "Read-only (can be allowed to verify payments)" };
export const TEAMS = ["confirmation", "packing", "admin"];
export const TEAM_LABEL = { confirmation: "Confirmation team", packing: "Dispatch team", admin: "Admin" };
export const TEAM_HINT = { confirmation: "Calls and confirms new orders", packing: "Prints slips, packs and hands orders to the courier", admin: "Sees and manages everything in Order Analytics" };
export const CERT_ROLES = ["issuer", "admin"];
export const CERT_LABEL = { issuer: "Certificate issuer / creator", admin: "Certificate admin" };
export const WS_ROLES = ["owner", "coordinator"];
export const WS_LABEL = { owner: "Task owner", coordinator: "Coordinator" };
export const ATT_ROLES = ["coordinator", "leader"];
export const ATT_LABEL = { coordinator: "Coordinator", leader: "Team Leader" };
export const ATT_HINT = { coordinator: "Marks the daily grid, adds leave for someone, and (at launch) approves every request", leader: "Approves the leave of the people they lead" };
export const FMS_FIELDS = { leadfms: { role: "leadFmsRole", name: "leadFmsName" }, salesfms: { role: "salesFmsRole", name: "salesFmsName" } };

// One plain line at the top of each app tab.
export const APP_HINT = {
  neworder: "New Order FMS: people with access work the booking follow-ups; which steps each person does is set inside the app, under Settings.",
  reminder: "Reminder List: people with access can open it and work on their tasks.",
  workshop: "Workshop PMS: Task owners work on their assigned tasks; Coordinators can also add new workshops; Admins approve every request.",
  tickets: "Help Tickets: everyone can raise and follow tickets.",
  orders: "Order Analytics: the Confirmation team calls and confirms new orders; the Dispatch team prints slips, packs and hands over; Admin sees and manages everything.",
  certificates: "Certificate Studio: Certificate admins manage templates and approve changes; Issuers issue certificates and request corrections.",
  emi: "EMI Manager: Admin does everything, Manager runs settings and collections, CRM enrols students and records payments, Viewer is read-only (Verifies lets them verify payments).",
  leadfms: "Lead FMS: Admins see all leads; Callers get leads assigned to their caller name.",
  salesfms: "Sales FMS: Admins see all leads; Callers get leads assigned to their caller name.",
  helpslip: "Help Slip: everyone can raise and follow slips.",
  attendance: "Attendance: hub admins are the Attendance Admin; tick Coordinator and / or Team Leader for those who mark the grid or approve leave; everyone else with access is a team member (a profile must also be added in Attendance > Team Members).",
};

const fmsRole = (u, app) => (u[FMS_FIELDS[app].role] || "caller");

// "Coordinator", "Confirmation team + Dispatch team", "Caller" ... — the person's role inside one app, as text.
export function roleText(app, u) {
  switch (app) {
    case "workshop": return u.canRequestWorkshops ? WS_LABEL.coordinator : WS_LABEL.owner;
    case "orders": return (u.ordersRoles || []).map((t) => TEAM_LABEL[t]).join(" + ");
    case "certificates": return CERT_LABEL[u.certRole || "issuer"];
    case "emi": return (u.emiRole || "CRM") + (u.emiCanVerify ? " (verifies)" : "");
    case "leadfms":
    case "salesfms": return fmsRole(u, app) === "admin" ? "Admin" : "Caller";
    case "attendance": return (u.attendanceRoles || []).map((r) => ATT_LABEL[r]).join(" + ") || "Team member";
    default: return "";
  }
}

// What a person can open, as short lines: ["Lead FMS · Caller", "Order Analytics · Dispatch team"]
export function accessSummary(u) {
  if (u.role === "admin") return ["All apps (account Admin)"];
  return ASSIGNABLE.filter((a) => u.apps.includes(a)).map((a) => { const r = roleText(a, u); return r ? `${APP_LABEL[a]} · ${r}` : APP_LABEL[a]; });
}

// People of one app, grouped by their role in it. Nobody is ever dropped: anyone who fits no group lands in "Other".
export function groupsFor(app, people) {
  const by = (match, defs) => {
    const groups = defs.map(([key, label]) => ({ key, label, rows: people.filter((u) => match(u, key)) }));
    const placed = new Set(groups.flatMap((g) => g.rows.map((u) => u._id)));
    const rest = people.filter((u) => !placed.has(u._id));
    return rest.length ? [...groups, { key: "other", label: "Other", rows: rest }] : groups;
  };
  switch (app) {
    case "workshop": return by((u, k) => (u.canRequestWorkshops ? "coordinator" : "owner") === k, [["coordinator", "Coordinators"], ["owner", "Task owners"]]);
    case "orders": return by((u, k) => (u.ordersRoles || []).includes(k), TEAMS.map((t) => [t, TEAM_LABEL[t]]));
    case "certificates": return by((u, k) => (u.certRole || "issuer") === k, [["admin", "Certificate admins"], ["issuer", "Certificate issuers / creators"]]);
    case "leadfms":
    case "salesfms": return by((u, k) => fmsRole(u, app) === k, [["admin", "Admins"], ["caller", "Callers"]]);
    case "attendance": return by((u, k) => (k === "member" ? !(u.attendanceRoles || []).length : (u.attendanceRoles || []).includes(k)), [["coordinator", "Coordinators"], ["leader", "Team Leaders"], ["member", "Team members"]]);
    case "emi": return [{ key: "all", label: "People with access", rows: [...people].sort((a, b) => EMI_ROLES.indexOf(a.emiRole || "CRM") - EMI_ROLES.indexOf(b.emiRole || "CRM") || a.name.localeCompare(b.name)) }];
    default: return [{ key: "all", label: "People with access", rows: people }];
  }
}

// The fields an app's role needs when someone is added to it (or copied from another person).
export const defaultRoleCfg = { workshopRole: "owner", teams: [], certRole: "issuer", emiRole: "CRM", emiCanVerify: false, fmsRole: "caller", copyFromLead: false, attRoles: [] };
export function roleBody(app, cfg, u) {
  switch (app) {
    case "workshop": return { canRequestWorkshops: cfg.workshopRole === "coordinator" };
    case "orders": return { ordersRoles: cfg.teams };
    case "certificates": return { certRole: cfg.certRole };
    case "emi": return { emiRole: cfg.emiRole, emiCanVerify: !!cfg.emiCanVerify };
    case "leadfms": return { leadFmsRole: cfg.fmsRole };
    case "salesfms": return cfg.copyFromLead && u?.apps.includes("leadfms") ? { salesFmsRole: fmsRole(u, "leadfms"), salesFmsName: u.leadFmsName || "" } : { salesFmsRole: cfg.fmsRole };
    case "attendance": return { attendanceRoles: cfg.attRoles };
    default: return {};
  }
}
