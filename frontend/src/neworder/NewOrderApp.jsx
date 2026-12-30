import React, { Suspense, useEffect, useState } from "react";
import { Routes, Route, NavLink, Navigate, useNavigate, useParams } from "react-router-dom";
import NewOrderLogo from "../components/NewOrderLogo.jsx";
import { useTheme } from "../context/ThemeContext.jsx";
import { useAuth } from "../context/AuthContext.jsx";
import { usePolling } from "../hooks/usePolling.js";
import { avatarStyleFromString, initials } from "../utils/colorFromString.js";
import PageLoader from "../components/PageLoader.jsx";
import RouteBoundary from "../components/RouteBoundary.jsx";
import { noApi } from "./api.js";
import Records from "./Records.jsx";
import SettingsPage from "./SettingsPage.jsx";
import Account from "../pages/Account.jsx";
import "./neworder.css";

function PipelinePage(props) {
  const { pid } = useParams();
  if (!props.pipelines.some((p) => p.id === pid)) return <Navigate to="/new-order" replace />;
  return <Records key={pid} pipeline={pid} {...props} />;
}

// New Order FMS (11th app): its own sidebar + routes, mounted at /new-order/*.
export default function NewOrderApp() {
  const { user, logout, isAdmin, hasReminder, hasWorkshop, hasTickets, hasOrders, hasCertificates, hasEmi, hasLeadFms, hasSalesFms, hasHelpSlip, hasAttendance } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const navigate = useNavigate();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [meta, setMeta] = useState(null);
  const [error, setError] = useState("");
  const load = () => noApi.get("/meta").then((m) => { setMeta(m); setError(""); }).catch((e) => setError(e.message));
  useEffect(() => { load(); }, []);
  usePolling(load, 30000);
  const otherApps = hasReminder || hasWorkshop || hasTickets || hasOrders || hasCertificates || hasEmi || hasLeadFms || hasSalesFms || hasHelpSlip || hasAttendance;

  const link = (to, label, badge, end) => (
    <NavLink key={to} to={to} end={end} className={({ isActive }) => "nav-link" + (isActive ? " active" : "")} onClick={() => setMobileOpen(false)}>
      <span>{label}</span>
      {badge > 0 && <span className="nav-badge">{badge > 99 ? "99+" : badge}</span>}
    </NavLink>
  );

  return (
    <div className="layout no-scope">
      <button type="button" className="mobile-menu-btn" aria-label="Toggle menu" onClick={() => setMobileOpen((v) => !v)}>
        <svg viewBox="0 0 24 24" width="20" height="20"><path d="M4 6h16M4 12h16M4 18h16" stroke="currentColor" strokeWidth="2" strokeLinecap="round" fill="none" /></svg>
      </button>
      {mobileOpen && <div className="sidebar-scrim" onClick={() => setMobileOpen(false)} />}
      <aside className={"sidebar" + (mobileOpen ? " mobile-open" : "")}>
        <div className="sidebar-top">
          <div className="brand">
            <NewOrderLogo size={36} />
            <div className="brand-text"><div className="brand-title">New Order FMS</div><div className="brand-sub">Booking to payment</div></div>
          </div>
          <button type="button" className="theme-toggle" onClick={toggleTheme} aria-label="Toggle theme">{theme === "dark" ? "☀" : "☾"}</button>
        </div>
        <nav>
          {link("/new-order", "All workflows", 0, true)}
          {meta?.pipelines.map((p) => link(`/new-order/w/${p.id}`, p.name, meta.counts[p.id]?.due))}
          {isAdmin && link("/new-order/settings", "Settings")}
          {otherApps && <button type="button" className="nav-link nav-link-switch" onClick={() => { sessionStorage.removeItem("hubChosen"); navigate("/hub"); }}><span>All apps</span></button>}
        </nav>
        <div className="sidebar-user">
          <NavLink to="/new-order/account" className="sidebar-user-link">
            <span className="avatar" style={avatarStyleFromString(user.name)}>{initials(user.name)}</span>
            <div className="sidebar-user-info"><div className="sidebar-user-name">{user.name}</div><div className="sidebar-user-role">{isAdmin ? "Admin" : "Member"}</div></div>
          </NavLink>
          <button type="button" className="sidebar-logout" onClick={logout} title="Sign out">⏻</button>
        </div>
      </aside>
      <main className="content">
        <RouteBoundary>
          <Suspense fallback={<PageLoader />}>
            {error && <p className="error">{error}</p>}
            {!meta ? !error && <PageLoader /> : (
              <Routes>
                <Route index element={<Records key="all" pipelines={meta.pipelines} onChanged={load} />} />
                <Route path="w/:pid" element={<PipelinePage pipelines={meta.pipelines} onChanged={load} />} />
                <Route path="settings" element={isAdmin ? <SettingsPage pipelines={meta.pipelines} /> : <Navigate to="/new-order" replace />} />
                <Route path="account" element={<Account />} />
                <Route path="*" element={<Navigate to="/new-order" replace />} />
              </Routes>
            )}
          </Suspense>
        </RouteBoundary>
      </main>
    </div>
  );
}
