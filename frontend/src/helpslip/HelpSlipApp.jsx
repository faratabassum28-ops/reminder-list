import React, { Suspense, useEffect, useState } from "react";
import { Routes, Route, NavLink, Navigate, useNavigate } from "react-router-dom";
import HelpSlipLogo from "../components/HelpSlipLogo.jsx";
import SlipAlerts from "../components/SlipAlerts.jsx";
import { useTheme } from "../context/ThemeContext.jsx";
import { useAuth } from "../context/AuthContext.jsx";
import { usePolling } from "../hooks/usePolling.js";
import { api } from "../api.js";
import { avatarStyleFromString, initials } from "../utils/colorFromString.js";
import { lazyRetry } from "../utils/lazyRetry.js";
import PageLoader from "../components/PageLoader.jsx";
import RouteBoundary from "../components/RouteBoundary.jsx";
import "./helpslip.css";

const HelpSlips = lazyRetry(() => import("../pages/HelpSlips.jsx"));
const HelpSlipsAll = lazyRetry(() => import("../pages/HelpSlipsAll.jsx"));
const Account = lazyRetry(() => import("../pages/Account.jsx"));

const I = {
  slip: "M7 3h7l5 5v11a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM14 3v5h5M9 13h6M9 17h4",
  all: "M4 6h16M4 12h16M4 18h10",
};

// The Help Slip app (9th app): its own sidebar + routes (mounted at /help-slip/*),
// separate from Help Tickets and the Reminder List. Any doer can raise a Help Slip to any
// other doer; the server only shows a slip to the person it was raised to, the person who
// submitted it, and admins (see backend/routes/helpSlips.js).
export default function HelpSlipApp() {
  const { user, logout, isAdmin, hasReminder, hasWorkshop, hasTickets, hasOrders, hasCertificates, hasEmi, hasLeadFms, hasSalesFms, hasAttendance, hasNewOrder } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const navigate = useNavigate();
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem("hs-sidebar-collapsed") === "1");
  const [mobileOpen, setMobileOpen] = useState(false);
  const [count, setCount] = useState({ inbox: 0, open: 0 });

  const loadCount = () => api.getHelpSlipCount().then(setCount).catch(() => {});
  useEffect(() => { loadCount(); }, []);
  usePolling(loadCount, 20000);
  useEffect(() => { localStorage.setItem("hs-sidebar-collapsed", collapsed ? "1" : "0"); }, [collapsed]);

  const links = [
    { to: "/help-slip", label: "Help Slip", end: true, icon: "slip", badge: count.inbox },
    ...(isAdmin ? [{ to: "/help-slip/all", label: "All Help Slips", icon: "all", badge: count.open }] : []),
  ];

  const backToHub = () => {
    sessionStorage.removeItem("hubChosen");
    navigate("/hub");
  };

  return (
    <div className={"layout hs-scope" + (collapsed ? " sidebar-collapsed" : "")}>
      <button type="button" className="mobile-menu-btn" aria-label="Toggle menu" onClick={() => setMobileOpen((v) => !v)}>
        <svg viewBox="0 0 24 24" width="20" height="20"><path d="M4 6h16M4 12h16M4 18h16" stroke="currentColor" strokeWidth="2" strokeLinecap="round" fill="none" /></svg>
      </button>
      {mobileOpen && <div className="sidebar-scrim" onClick={() => setMobileOpen(false)} />}

      <aside className={"sidebar" + (mobileOpen ? " mobile-open" : "")}>
        <div className="sidebar-top">
          <div className="brand">
            <HelpSlipLogo size={36} />
            {!collapsed && (
              <div className="brand-text">
                <div className="brand-title">Help Slip</div>
                <div className="brand-sub">Raise, track, resolve</div>
              </div>
            )}
          </div>
          <div style={{ display: "flex", gap: 6, flexShrink: 0, alignItems: "center" }}>
            <button type="button" className="theme-toggle" onClick={toggleTheme} aria-label="Toggle theme" title="Toggle theme">
              {theme === "dark" ? "☀" : "☾"}
            </button>
            <button type="button" className="collapse-btn" onClick={() => setCollapsed((v) => !v)} aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}>
              <svg viewBox="0 0 24 24" width="16" height="16" style={{ transform: collapsed ? "rotate(180deg)" : "none" }}>
                <path d="M15 5l-7 7 7 7" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" fill="none" />
              </svg>
            </button>
          </div>
        </div>

        <nav>
          {links.map((l) => (
            <NavLink
              key={l.to}
              to={l.to}
              end={l.end}
              title={collapsed ? l.label : undefined}
              className={({ isActive }) => "nav-link" + (isActive ? " active" : "")}
              onClick={() => setMobileOpen(false)}
            >
              <span className="nav-icon-wrap">
                <svg className="nav-icon" viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                  <path d={I[l.icon]} />
                </svg>
                {l.badge > 0 && collapsed && <span className="nav-icon-dot" aria-hidden="true" />}
              </span>
              {!collapsed && <span>{l.label}</span>}
              {l.badge > 0 && !collapsed && <span className="nav-badge">{l.badge > 9 ? "9+" : l.badge}</span>}
            </NavLink>
          ))}
          {(hasReminder || hasWorkshop || hasTickets || hasOrders || hasCertificates || hasEmi || hasLeadFms || hasSalesFms || hasAttendance || hasNewOrder) && (
            <button type="button" className="nav-link hs-switch" onClick={backToHub} title="Switch app">
              <span className="nav-icon-wrap">
                <svg className="nav-icon" viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z" />
                </svg>
              </span>
              {!collapsed && <span>All apps</span>}
            </button>
          )}
        </nav>

        <div className="sidebar-user">
          <NavLink to="/help-slip/account" className="sidebar-user-link" title={collapsed ? user.name : undefined}>
            <span className="avatar" style={avatarStyleFromString(user.name)}>{initials(user.name)}</span>
            {!collapsed && (
              <div className="sidebar-user-info">
                <div className="sidebar-user-name">{user.name}</div>
                <div className="sidebar-user-role">{isAdmin ? "Admin" : "Member"}</div>
              </div>
            )}
          </NavLink>
          <button type="button" className="sidebar-logout" onClick={logout} title="Sign out">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9" />
            </svg>
            {!collapsed && <span>Sign Out</span>}
          </button>
        </div>
      </aside>

      <main className="content">
        <SlipAlerts />
        <RouteBoundary>
        <Suspense fallback={<PageLoader />}>
          <Routes>
            <Route index element={<HelpSlips onChanged={loadCount} />} />
            <Route path="all" element={isAdmin ? <HelpSlipsAll onChanged={loadCount} /> : <Navigate to="/help-slip" replace />} />
            <Route path="account" element={<Account />} />
            <Route path="*" element={<Navigate to="/help-slip" replace />} />
          </Routes>
        </Suspense>
        </RouteBoundary>
      </main>
    </div>
  );
}
