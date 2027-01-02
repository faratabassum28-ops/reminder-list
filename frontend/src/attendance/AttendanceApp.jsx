import React, { Suspense, useCallback, useEffect, useState } from "react";
import { Routes, Route, NavLink, Navigate, useNavigate } from "react-router-dom";
import AttendanceLogo from "../components/AttendanceLogo.jsx";
import { useTheme } from "../context/ThemeContext.jsx";
import { useAuth } from "../context/AuthContext.jsx";
import { usePolling } from "../hooks/usePolling.js";
import { api } from "../api.js";
import { avatarStyleFromString, initials } from "../utils/colorFromString.js";
import { lazyRetry } from "../utils/lazyRetry.js";
import PageLoader from "../components/PageLoader.jsx";
import RouteBoundary from "../components/RouteBoundary.jsx";
import { AttContext, Empty } from "./ui.jsx";
import "./attendance.css";

const GridPage = lazyRetry(() => import("./GridPage.jsx"));
const CalendarPage = lazyRetry(() => import("./CalendarPage.jsx"));
const RaiseLeavePage = lazyRetry(() => import("./RaiseLeavePage.jsx"));
const ApprovalsPage = lazyRetry(() => import("./ApprovalsPage.jsx"));
const HolidaysPage = lazyRetry(() => import("./HolidaysPage.jsx"));
const MembersPage = lazyRetry(() => import("./MembersPage.jsx"));
const TimelinesPage = lazyRetry(() => import("./TimelinesPage.jsx"));
const ApprovalSettingsPage = lazyRetry(() => import("./ApprovalSettingsPage.jsx"));
const MonthClosePage = lazyRetry(() => import("./MonthClosePage.jsx"));
const NoticesPage = lazyRetry(() => import("./NoticesPage.jsx"));
const Account = lazyRetry(() => import("../pages/Account.jsx"));

const I = {
  grid: "M3 5h18M3 10h18M3 15h18M3 20h18M8 3v18M14 3v18",
  cal: "M7 3v3M17 3v3M4 8h16M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1ZM9 14l2 2 4-4",
  leave: "M12 5v14M5 12h14",
  check: "M5 12l4 4 10-10",
  star: "M12 3l2.6 5.6 6.1.7-4.5 4.2 1.2 6L12 16.5 6.6 19.5l1.2-6L3.3 9.3l6.1-.7L12 3Z",
  people: "M16 11a3 3 0 1 0-6 0 3 3 0 0 0 6 0ZM5 20a7 7 0 0 1 14 0M19 9a2.5 2.5 0 1 0-2-4M21 17a5 5 0 0 0-3-4.4",
  clock: "M12 7v5l3 2M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z",
  lock: "M7 11V8a5 5 0 0 1 10 0v3M6 11h12a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1Z",
  bell: "M6 17h12l-1.5-2V10a4.5 4.5 0 0 0-9 0v5L6 17ZM10 20h4",
};

// The Attendance app (10th app): its own sidebar + routes (mounted at /attendance/*).
// Who sees what comes from /attendance/me (Admin = hub admin; Coordinator / Team Leader are set on the Users page).
export default function AttendanceApp() {
  const { user, logout, hasReminder, hasWorkshop, hasTickets, hasOrders, hasCertificates, hasEmi, hasLeadFms, hasSalesFms, hasHelpSlip, hasNewOrder } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const navigate = useNavigate();
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem("at-sidebar-collapsed") === "1");
  const [mobileOpen, setMobileOpen] = useState(false);
  const [me, setMe] = useState(null);
  const [loadErr, setLoadErr] = useState("");
  const [count, setCount] = useState({ pending: 0, unread: 0 });

  const loadMe = useCallback(() => api.att("/me").then((m) => { setMe(m); setLoadErr(""); }).catch((e) => setLoadErr(e.message)), []);
  const loadCount = useCallback(() => api.att("/count").then(setCount).catch(() => {}), []);
  useEffect(() => { loadMe(); loadCount(); }, [loadMe, loadCount]);
  usePolling(loadCount, 30000);
  useEffect(() => { localStorage.setItem("at-sidebar-collapsed", collapsed ? "1" : "0"); }, [collapsed]);

  if (loadErr) return <div className="content"><div className="empty-state">Couldn't open Attendance: {loadErr} <button type="button" onClick={loadMe}>Try again</button></div></div>;
  if (!me) return <PageLoader />;

  const r = me.roles;
  const limited = !r.canMark; // everyone except Admin and Coordinator
  const allLinks = [
    ...(r.canMark ? [{ to: "/attendance/grid", label: "Attendance Grid", icon: "grid" }] : []),
    ...(me.profile || !r.canMark ? [{ to: "/attendance/calendar", label: "My Calendar", icon: "cal" }] : []),
    ...(me.profile || r.canMark ? [{ to: "/attendance/leave", label: "Raise Leave", icon: "leave" }] : []),
    ...(r.canApprove ? [{ to: "/attendance/approvals", label: "Approvals", icon: "check", badge: count.pending }] : []),
    { to: "/attendance/holidays", label: "Holidays", icon: "star" },
    ...(r.canMark ? [{ to: "/attendance/members", label: "Team Members", icon: "people" }] : []),
    ...(r.admin ? [{ to: "/attendance/timelines", label: "Work Timelines", icon: "clock" }, { to: "/attendance/month", label: "Month Close", icon: "lock" }, { to: "/attendance/approval-settings", label: "Approval Settings", icon: "check" }] : []),
    { to: "/attendance/notices", label: "Notifications", icon: "bell", badge: count.unread },
  ];
  const links = limited
    ? [
        { to: "/attendance/leave", label: "Raise Leave", icon: "leave" },
        { to: "/attendance/approvals", label: "Leave Approval", icon: "check", badge: count.pending },
        { to: "/attendance/notices", label: "Notifications", icon: "bell", badge: count.unread },
      ]
    : allLinks;
  const home = limited ? "leave" : "grid";
  const roleText = r.admin ? "Admin" : [r.coordinator && "Coordinator", r.leader && "Team Leader"].filter(Boolean).join(" + ") || "Team member";
  const backToHub = () => { sessionStorage.removeItem("hubChosen"); navigate("/hub"); };

  return (
    <AttContext.Provider value={{ me, reloadMe: loadMe, reloadCount: loadCount }}>
      <div className={"layout at-scope" + (collapsed ? " sidebar-collapsed" : "")}>
        <button type="button" className="mobile-menu-btn" aria-label="Toggle menu" onClick={() => setMobileOpen((v) => !v)}>
          <svg viewBox="0 0 24 24" width="20" height="20"><path d="M4 6h16M4 12h16M4 18h16" stroke="currentColor" strokeWidth="2" strokeLinecap="round" fill="none" /></svg>
        </button>
        {mobileOpen && <div className="sidebar-scrim" onClick={() => setMobileOpen(false)} />}

        <aside className={"sidebar" + (mobileOpen ? " mobile-open" : "")}>
          <div className="sidebar-top">
            <div className="brand">
              <AttendanceLogo size={36} />
              {!collapsed && (
                <div className="brand-text">
                  <div className="brand-title">{limited ? "Raise Leave Dashboard" : "Attendance"}</div>
                  <div className="brand-sub">Days, leave, salary</div>
                </div>
              )}
            </div>
            <div style={{ display: "flex", gap: 6, flexShrink: 0, alignItems: "center" }}>
              <button type="button" className="theme-toggle" onClick={toggleTheme} aria-label="Toggle theme" title="Toggle theme">{theme === "dark" ? "☀" : "☾"}</button>
              <button type="button" className="collapse-btn" onClick={() => setCollapsed((v) => !v)} aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}>
                <svg viewBox="0 0 24 24" width="16" height="16" style={{ transform: collapsed ? "rotate(180deg)" : "none" }}><path d="M15 5l-7 7 7 7" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" fill="none" /></svg>
              </button>
            </div>
          </div>

          <nav>
            {links.map((l) => (
              <NavLink key={l.to} to={l.to} title={collapsed ? l.label : undefined} className={({ isActive }) => "nav-link" + (isActive ? " active" : "")} onClick={() => setMobileOpen(false)}>
                <span className="nav-icon-wrap">
                  <svg className="nav-icon" viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d={I[l.icon]} /></svg>
                  {l.badge > 0 && collapsed && <span className="nav-icon-dot" aria-hidden="true" />}
                </span>
                {!collapsed && <span>{l.label}</span>}
                {l.badge > 0 && !collapsed && <span className="nav-badge">{l.badge > 9 ? "9+" : l.badge}</span>}
              </NavLink>
            ))}
            {(hasReminder || hasWorkshop || hasTickets || hasOrders || hasCertificates || hasEmi || hasLeadFms || hasSalesFms || hasHelpSlip || hasNewOrder) && (
              <button type="button" className="nav-link at-switch" onClick={backToHub} title="Switch app">
                <span className="nav-icon-wrap">
                  <svg className="nav-icon" viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z" /></svg>
                </span>
                {!collapsed && <span>All apps</span>}
              </button>
            )}
          </nav>

          <div className="sidebar-user">
            <NavLink to="/attendance/account" className="sidebar-user-link" title={collapsed ? user.name : undefined}>
              <span className="avatar" style={avatarStyleFromString(user.name)}>{initials(user.name)}</span>
              {!collapsed && (
                <div className="sidebar-user-info">
                  <div className="sidebar-user-name">{user.name}</div>
                  <div className="sidebar-user-role">{roleText}</div>
                </div>
              )}
            </NavLink>
            <button type="button" className="sidebar-logout" onClick={logout} title="Sign out">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9" /></svg>
              {!collapsed && <span>Sign Out</span>}
            </button>
          </div>
        </aside>

        <main className="content">
          <RouteBoundary>
            <Suspense fallback={<PageLoader />}>
              <Routes>
                <Route index element={<Navigate to={home} replace />} />
                <Route path="grid" element={r.canMark ? <GridPage /> : <Navigate to="/attendance" replace />} />
                <Route path="calendar" element={limited ? <Navigate to="/attendance/leave" replace /> : <CalendarPage />} />
                <Route path="leave" element={<RaiseLeavePage />} />
                <Route path="approvals" element={r.canApprove ? <ApprovalsPage onChanged={loadCount} /> : <Empty>You are not a leave approver.</Empty>} />
                <Route path="approval-settings" element={r.admin ? <ApprovalSettingsPage /> : <Navigate to="/attendance" replace />} />
                <Route path="holidays" element={limited ? <Navigate to="/attendance/leave" replace /> : <HolidaysPage />} />
                <Route path="members" element={r.canMark ? <MembersPage /> : <Navigate to="/attendance" replace />} />
                <Route path="timelines" element={r.admin ? <TimelinesPage /> : <Navigate to="/attendance" replace />} />
                <Route path="month" element={r.admin ? <MonthClosePage /> : <Navigate to="/attendance" replace />} />
                <Route path="notices" element={<NoticesPage onChanged={loadCount} />} />
                <Route path="account" element={<Account />} />
                <Route path="*" element={<Navigate to="/attendance" replace />} />
              </Routes>
            </Suspense>
          </RouteBoundary>
        </main>
      </div>
    </AttContext.Provider>
  );
}
