import React, { Suspense, useEffect, useMemo, useState } from "react";
import { Routes, Route, NavLink, Navigate, useNavigate, useLocation } from "react-router-dom";
import LoadingScreen from "../components/LoadingScreen.jsx";
import PageLoader from "../components/PageLoader.jsx";
import RouteBoundary from "../components/RouteBoundary.jsx";
import Logo from "../components/Logo.jsx";
import { useAuth } from "../context/AuthContext.jsx";
import { lazyRetry } from "../utils/lazyRetry.js";
import { api, useApi } from "./api.js";
import { StaffProvider, useStaff } from "./staff.jsx";
import { FilterProvider } from "./filters.jsx";
import { isAdmin, rolesOf, ROLE_LABEL } from "./flowUi.js";
import { BRANDS, getBrand, getBrandId, isWholesale, setBrandId } from "./brand.js";
import { deskHome } from "./pages/desk/deskHome.js";
import { LabelsProvider, useLabels } from "./pages/desk/shared.jsx";
import "./orders.css";
import "./desk-redesign.css";

const Overview = lazyRetry(() => import("./pages/Overview.jsx"));
const ShopifyDesk = lazyRetry(() => import("./pages/desk/ShopifyDesk.jsx"));
// The four Shopify desk report pages now live in the sidebar, under "Shopify desk".
const DeskOverview = lazyRetry(() => import("./pages/desk/DeskOverview.jsx"));
const OrderFunnel = lazyRetry(() => import("./pages/desk/OrderFunnel.jsx"));
const DeskOrders = lazyRetry(() => import("./pages/desk/DeskOrders.jsx"));
const OrderAnalysis = lazyRetry(() => import("./pages/desk/OrderAnalysis.jsx"));
const TeamDashboard = lazyRetry(() => import("./pages/TeamDashboard.jsx"));
const NdrPage = lazyRetry(() => import("./pages/courier/NdrPage.jsx"));
const RtoPage = lazyRetry(() => import("./pages/courier/RtoPage.jsx"));
const Inventory = lazyRetry(() => import("./pages/Inventory.jsx"));
const WeightPage = lazyRetry(() => import("./pages/courier/WeightPage.jsx"));
const Trends = lazyRetry(() => import("./pages/Trends.jsx"));
const PaymentMode = lazyRetry(() => import("./pages/PaymentMode.jsx"));
const Campaigns = lazyRetry(() => import("./pages/Campaigns.jsx"));
const Reasons = lazyRetry(() => import("./pages/Reasons.jsx"));
const Issues = lazyRetry(() => import("./pages/Issues.jsx"));
const Settings = lazyRetry(() => import("./pages/Settings.jsx"));
const Compare = lazyRetry(() => import("./pages/Compare.jsx"));
// Wholesale workspace (orders from the Wholesale sheet): its own two screens; the Dispatch queue is the same Shopify desk.
const WholesaleOverview = lazyRetry(() => import("./pages/wholesale/WholesaleOverview.jsx"));
const WholesaleCustomers = lazyRetry(() => import("./pages/wholesale/WholesaleCustomers.jsx"));

// Once the first screen is up, quietly download the other pages in the background so a click never waits for a file.
const warmPages = () => isWholesale() ? [import("./pages/wholesale/WholesaleOverview.jsx"), import("./pages/wholesale/WholesaleCustomers.jsx"), import("./pages/desk/ShopifyDesk.jsx")].forEach((p) => p.catch(() => {})) : [
  import("./pages/Overview.jsx"), import("./pages/desk/DeskOverview.jsx"), import("./pages/desk/OrderFunnel.jsx"), import("./pages/desk/DeskOrders.jsx"),
  import("./pages/desk/OrderAnalysis.jsx"), import("./pages/TeamDashboard.jsx"), import("./pages/courier/NdrPage.jsx"), import("./pages/courier/RtoPage.jsx"),
  import("./pages/Inventory.jsx"), import("./pages/courier/WeightPage.jsx"), import("./pages/Trends.jsx"), import("./pages/PaymentMode.jsx"), import("./pages/Campaigns.jsx"),
  import("./pages/Reasons.jsx"), import("./pages/Issues.jsx"), import("./pages/Settings.jsx"),
].forEach((p) => p.catch(() => {}));

const O = "/orders";
// Third item 'sub' = an indented entry that lives under the item above it.
const NAV = [
  ["", "Overview", "overview"],
  ["/shopify-desk", "Shopify desk", "desk"],
  ["/desk-overview", "Desk overview", "deskOverview", "sub"],
  ["/order-funnel", "Order funnel", "deskFunnel", "sub"],
  ["/shopify-orders", "Shopify orders", "deskOrders", "sub"],
  ["/order-analysis", "Order analysis", "deskAnalysis", "sub"],
  ["/ndr", "Non-Delivery Report (NDR)", "ndr", "sub"],
  ["/rto", "RTO & Returns", "rto", "sub"],
  ["/weight-discrepancy", "Weight Discrepancy", "weight", "sub"],
  ["/inventory", "Inventory", "inventory"],
  ["/team-performance", "Team Performance", "team"],
  ["/trends", "Trends", "trends"],
  ["/payment-mode", "Payment mode", "payment"],
  ["/campaigns", "Campaigns", "campaigns"],
  ["/reasons", "Reasons", "reasons"],
  ["/issues", "Data issues", "issues"],
  ["/settings", "Settings", "settings"],
];

// The Wholesale workspace has a deliberately small sidebar: Overview, Shopify desk (Dispatch queue only) and Customers (the names stored from the sheet).
const WH_NAV = [
  ["", "Overview", "overview"],
  ["/shopify-desk", "Shopify desk", "desk"],
  ["/customers", "Customers", "customers"],
];
const WH_ROLE_PAGES = { confirmation: ["overview", "customers"], packing: ["overview", "desk", "deskDispatch", "customers"] };

// Which pages each team may open. Admin sees all of NAV; the others get exactly these (the server enforces the same rules).
const ROLE_PAGES = {
  confirmation: ["overview", "desk", "deskConfirm", "deskPending", "deskTransit", "deskPartial", "deskCancelled", "deskOrders", "deskAnalysis", "ndr", "rto", "inventory"],
  packing: ["overview", "desk", "deskDispatch", "deskTransit", "deskOrders", "deskAnalysis", "ndr", "rto", "weight", "inventory"],
};
// These pages read the desk's own labels, so each one is wrapped in the same provider the desk uses.
const Desk = ({ title, children }) => <LabelsProvider><div className="sd"><div className="sd-top"><h1>{title}</h1></div><div className="sd-body">{children}</div></div></LabelsProvider>;
const pagesFor = (user) => (isAdmin(user) ? null : [...new Set(["overview", ...rolesOf(user).flatMap((r) => (isWholesale() ? WH_ROLE_PAGES : ROLE_PAGES)[r] || [])])]);

// Small live counts next to the two desks: what is waiting, and what is overdue.
function useBadges() {
  const [b, setB] = useState(null);
  useEffect(() => {
    let live = true;
    const load = async () => {
      if (document.hidden) return;
      try {
        // each count is fetched on its own: a role that may not read one of them still gets the others
        const [s, c] = await Promise.all([api.get("/desk/counts").catch(() => null), api.get("/desk/cases/counts").catch(() => null)]);
        if (live) setB({ shop: s, cases: c });
      } catch (e) { /* offline: no badges */ }
    };
    load();
    const t = setInterval(load, 60000);
    window.addEventListener("desk-changed", load);
    return () => { live = false; clearInterval(t); window.removeEventListener("desk-changed", load); };
  }, []);
  return b;
}

// Live counts next to the desks (red = calls due now, grey = how many are open).
function Badge({ keyName, badges, dot = false }) {
  if (!badges) return null;
  if (dot) { const el = BadgeInner({ keyName, badges }); return el && el.props.className.includes("bad") ? <i className="rail-dot" title={el.props.title} /> : null; }
  return BadgeInner({ keyName, badges });
}
function BadgeInner({ keyName, badges }) {
  const sh = badges.shop;
  if (sh) {
    if (keyName === "desk") {
      const open = (sh.confirm ? sh.confirm.total : 0) + (sh.pending ? sh.pending.total : 0) + (sh.dispatch || 0);
      const hot = (sh.confirm ? sh.confirm.due : 0) + (sh.pending ? sh.pending.due : 0) + (sh.dispatchSteps ? sh.dispatchSteps.overdue : 0);
      return open > 0 ? <span className={`nav-badge ${hot > 0 ? "bad" : ""}`} title={hot > 0 ? `${hot} due now across all queues` : `${open} open across all queues`}>{hot > 0 ? hot : open}</span> : null;
    }
    const pill = (open, hot, hotTitle) => (open > 0 ? <span className={`nav-badge ${hot > 0 ? "bad" : ""}`} title={hot > 0 ? `${hot} ${hotTitle}` : `${open} open`}>{hot > 0 ? hot : open}</span> : null);
    if (keyName === "deskConfirm" && sh.confirm) return pill(sh.confirm.total, sh.confirm.due, "calls due now");
    if (keyName === "deskPending" && sh.pending) return pill(sh.pending.total, sh.pending.due, "calls due now");
    if (keyName === "deskDispatch") return pill(sh.dispatch, sh.dispatchSteps ? sh.dispatchSteps.overdue : 0, "overdue");
    if (keyName === "deskPartial") return pill(sh.partial, 0, "");
    if (keyName === "deskCancelled") return pill(sh.cancelled, 0, "");
  }
  const c = badges.cases;
  if (c) {
    if (keyName === "ndr" && c.ndr && c.ndr.open > 0) return <span className={`nav-badge ${c.ndr.due > 0 ? "bad" : ""}`} title={`${c.ndr.due} due now`}>{c.ndr.due > 0 ? c.ndr.due : c.ndr.open}</span>;
    if (keyName === "rto" && c.rto && c.rto.pending > 0) return <span className="nav-badge" title="RTO not yet received">{c.rto.pending}</span>;
    if (keyName === "weight" && c.weight && c.weight.open > 0) return <span className="nav-badge" title="Open cases">{c.weight.open}</span>;
  }
  return null;
}

// Text of the rail tooltip: "Shopify desk · 7 due now across all queues".
function tipText(label, key, badges) {
  const el = badges ? BadgeInner({ keyName: key, badges }) : null;
  return el && el.props && el.props.title ? `${label} · ${el.props.title}` : label;
}

// "Sheet checked N min ago" for admins; turns red if the sync falls behind. Also tells every open screen when new data landed.
function SyncNote() {
  const { data, reload } = useApi("/sync/status");
  useEffect(() => { const t = setInterval(reload, 60000); return () => clearInterval(t); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    let seen = null;
    const poll = async () => {
      if (document.hidden) return;
      try {
        const s = await api.get("/sync/status");
        const at = s.lastOk && s.lastOk.at;
        if (seen && at && at !== seen) window.dispatchEvent(new Event("data-updated"));
        if (at) seen = at;
      } catch (e) { /* offline or locked: try again next tick */ }
    };
    poll();
    const t = setInterval(poll, 10000);
    return () => clearInterval(t);
  }, []);
  const check = data && data.lastCheck;
  if (!check) return <div className="sync-note">No sheet data loaded yet</div>;
  const mins = Math.max(0, Math.round((Date.now() - new Date(check.at).getTime()) / 60000));
  const every = (data.config && data.config.autoSyncMin) || 15;
  const behind = mins > Math.max(45, every * 3);
  const ago = mins < 1 ? "just now" : mins < 60 ? `${mins} min ago` : `${Math.round(mins / 60)} h ago`;
  return (
    <div className="sync-note" style={behind ? { color: "#b42318" } : undefined}>
      {behind ? `Sync is behind: last check ${ago}` : `Sheet checked ${ago}`}
      {data.last && !data.last.ok && <div>Last attempt failed. See Settings.</div>}
    </div>
  );
}

// Wholesale sidebar: "Customers" with the stored names under it (the latest few; the Customers page has all of them).
function CustomerNames({ onPick }) {
  const { data } = useApi("/wholesale/customers", { limit: 8, sort: "recent" });
  const names = (data && data.customers) || [];
  return (
    <>
      <NavLink to={O + "/customers"} end className={({ isActive }) => (isActive ? "active" : "")} onClick={onPick}>
        <span>Customers</span>{data && data.total > 0 ? <span className="nav-badge" title={`${data.total} names stored`}>{data.total}</span> : null}
      </NavLink>
      {names.map((c) => (
        <NavLink key={c.key} to={`${O}/customers/${encodeURIComponent(c.key)}`} className={({ isActive }) => `sub wh-name ${isActive ? "active" : ""}`} onClick={onPick} title={`${c.name} · ${c.orders} ${c.orders === 1 ? "order" : "orders"}`}>
          <span>{c.name}</span>
        </NavLink>
      ))}
    </>
  );
}

// "Sheet checked N min ago" for the Wholesale workspace.
function WholesaleSyncNote() {
  const { data, reload } = useApi("/wholesale/sync");
  useEffect(() => { const t = setInterval(reload, 60000); return () => clearInterval(t); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    let seen = null;
    const poll = async () => {
      if (document.hidden) return;
      try { const s = await api.get("/wholesale/sync"); const at = s.last && s.last.at; if (seen && at && at !== seen) window.dispatchEvent(new Event("data-updated")); if (at) seen = at; } catch (e) { /* offline: try again next tick */ }
    };
    poll();
    const t = setInterval(poll, 15000);
    return () => clearInterval(t);
  }, []);
  const last = data && data.last;
  if (!last) return <div className="sync-note">Sheet not read yet</div>;
  const mins = Math.max(0, Math.round((Date.now() - new Date(last.at).getTime()) / 60000));
  const ago = mins < 1 ? "just now" : mins < 60 ? `${mins} min ago` : `${Math.round(mins / 60)} h ago`;
  return <div className="sync-note" style={!last.ok ? { color: "#b42318" } : undefined}>{last.ok ? `Sheet checked ${ago}` : `Sheet check failed ${ago}`}</div>;
}

// The desk pages in the sidebar use the names the admin chose in Settings (Names & labels).
function NavLabel({ text }) { const { L } = useLabels(); return <>{/^tab[A-Z]/.test(text) ? L(text) : text}</>; }

// Small line icons for the collapsed (icon) sidebar.
const ICONS = {
  overview: 'M3 3h5v5H3zM10 3h5v5h-5zM3 10h5v5H3zM10 10h5v5h-5z',
  desk: 'M2 10l2-6h10l2 6v4H2zM2 10h4l1 2h4l1-2h4',
  deskOverview: 'M3 15V8M8 15V3M13 15V10',
  deskFunnel: 'M2 3h14l-5 6v5l-4 1V9z',
  deskOrders: 'M5 4h10M5 9h10M5 14h10M2 4h.5M2 9h.5M2 14h.5',
  deskAnalysis: 'M3 14l4-5 3 3 5-7',
  ndr: 'M9 2l7 13H2zM9 7v4M9 13h.01',
  rto: 'M7 4L3 8l4 4M3 8h8a4 4 0 010 8h-2',
  weight: 'M3 6h12l-1 9H4zM7 6a2 2 0 014 0',
  inventory: 'M2 5l7-3 7 3v8l-7 3-7-3zM2 5l7 3 7-3M9 8v8',
  team: 'M6 8a3 3 0 100-6 3 3 0 000 6zM1 16a5 5 0 0110 0M13 7a2.5 2.5 0 100-5M13 11a4 4 0 014 5',
  customers: 'M6 8a3 3 0 100-6 3 3 0 000 6zM1 16a5 5 0 0110 0M13 7a2.5 2.5 0 100-5M13 11a4 4 0 014 5',
  trends: 'M2 13l4-4 3 3 6-7M11 5h4v4',
  payment: 'M2 5h14v9H2zM2 8h14',
  campaigns: 'M3 3v13M3 4h10l-2 3 2 3H3',
  reasons: 'M3 4h12v8H8l-3 3v-3H3z',
  issues: 'M9 2a7 7 0 100 14A7 7 0 009 2zM9 6v4M9 12.5h.01',
  settings: 'M9 6.5a2.5 2.5 0 100 5 2.5 2.5 0 000-5zM9 1.5v2M9 14.5v2M1.5 9h2M14.5 9h2M3.7 3.7l1.4 1.4M12.9 12.9l1.4 1.4M14.3 3.7l-1.4 1.4M5.1 12.9l-1.4 1.4',
};
const NavIcon = ({ k }) => <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d={ICONS[k] || 'M9 4a5 5 0 100 10A5 5 0 009 4z'} /></svg>;

const BREAK_AFTER = new Set(["overview", "weight", "issues"]); // visual groups: Overview | Shopify desk + its reports | other reports | Settings
const Chevron = ({ dir }) => <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d={dir === "left" ? "M10 3L5 8l5 5" : "M6 3l5 5-5 5"} /></svg>;
const AppsIcon = () => <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="currentColor"><rect x="2" y="2" width="5" height="5" rx="1.2" /><rect x="9" y="2" width="5" height="5" rx="1.2" /><rect x="2" y="9" width="5" height="5" rx="1.2" /><rect x="9" y="9" width="5" height="5" rx="1.2" /></svg>;

function useMedia(q) {
  const [n, setN] = useState(() => window.matchMedia(q).matches);
  useEffect(() => { const m = window.matchMedia(q); const on = () => setN(m.matches); m.addEventListener("change", on); return () => m.removeEventListener("change", on); }, [q]);
  return n;
}
const useNarrow = () => useMedia("(max-width: 860px)");
const useWide = () => useMedia("(min-width: 1440px)"); // big screens have room for the open sidebar next to the queues

// The workspaces of Order Analytics (MySoulOrders / Atwaa / Wholesale / Compare) as one dropdown at the top of the sidebar.
// Switching reloads every screen against the other workspace, exactly as the old tabs did.
const BrandCtx = React.createContext({ brand: "mysoul", pick: () => {} });
function WorkspaceMenu({ showCompare, compact = false }) {
  const { brand, pick } = React.useContext(BrandCtx);
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const onCompare = pathname === O + "/compare";
  const value = onCompare ? "compare" : brand;
  const change = (v) => { if (v === "compare") navigate(O + "/compare"); else pick(v); };
  const current = onCompare ? "Compare" : getBrand().label;
  return (
    <label className={"oa-ws" + (compact ? " compact" : "")} title={"Workspace: " + current}>
      <span className="oa-ws-badge" aria-hidden="true">{current[0]}</span>
      {!compact && <span className="oa-ws-name">{current}</span>}
      {!compact && <span className="oa-ws-caret" aria-hidden="true">▾</span>}
      <select value={value} onChange={(e) => change(e.target.value)} aria-label="Workspace">
        {BRANDS.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
        {showCompare && <option value="compare">Compare</option>}
      </select>
    </label>
  );
}

function Shell({ user }) {
  const { logout, hasReminder, hasWorkshop, hasTickets, hasCertificates, hasEmi, hasLeadFms, hasSalesFms, hasHelpSlip, hasAttendance, hasNewOrder } = useAuth();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  // Sidebar: full list or a 60px icon rail. On the desk pages it starts as the rail (more room for the queues); elsewhere it starts full.
  // Once someone picks one, that choice is kept on every page. (It no longer folds by itself when a link is clicked.)
  const [pref, setPref] = useState(() => { try { return localStorage.getItem("oa-side"); } catch (e) { return null; } });
  const setSide = (v) => { setPref(v); try { localStorage.setItem("oa-side", v); } catch (e) { /* not remembered */ } };
  const narrow = useNarrow();
  const wide = useWide();
  // Hover/focus tooltip for the icon-only rail: the page name and its count (the browser's own title tip is slow and shows no count).
  const [tip, setTip] = useState(null);
  const showTip = (e, text) => { const r = e.currentTarget.getBoundingClientRect(); setTip({ text, top: r.top + r.height / 2, left: r.right + 10 }); };
  const hideTip = () => setTip(null);
  useEffect(() => { const prev = document.title; document.title = "MySoul Orders"; return () => { document.title = prev; }; }, []);
  // Order Analytics is LIGHT only (no dark theme). The hub's theme does not change it.
  const badges = useBadges();
  useEffect(() => { const t = setTimeout(warmPages, 1500); return () => clearTimeout(t); }, []);
  const onCompare = pathname === O + "/compare"; // the Compare tab is a full-width page: no side menu
  const onDesk = pathname.startsWith(O + "/shopify-desk");
  const collapsed = !narrow && (pref ? pref === "rail" : onDesk && !wide); // no saved choice: the desk starts as the rail, except on screens 1440px or wider
  const setCollapsed = (c) => setSide(c ? "rail" : "full");
  // Pressing any item in the open menu folds it to the icon rail, so the page gets the full width. The open button (top of the rail) brings it back.
  const closeMenu = () => { if (!narrow) setCollapsed(true); };

  const allowed = pagesFor(user); // null = admin: everything
  const ok = (key) => !allowed || allowed.includes(key);
  const guard = (key, el) => (ok(key) ? el : <Navigate to={O} replace />);
  const wh = isWholesale();
  const nav = (wh ? WH_NAV : NAV).filter(([, , key]) => ok(key)).map(([to, label, key, kind]) => [key === "desk" ? deskHome(user) : O + to, label, key, kind]);
  const switchApp = hasReminder || hasWorkshop || hasTickets || hasCertificates || hasEmi || hasLeadFms || hasSalesFms || hasHelpSlip || hasAttendance || hasNewOrder;
  const roleText = isAdmin(user) ? "Admin" : rolesOf(user).map((r) => ROLE_LABEL[r].replace(" team", "")).join(" + ");
  const toApps = (e) => { e.preventDefault(); sessionStorage.removeItem("hubChosen"); navigate("/hub"); };

  return (
    <div className="oa-scope" data-oa-theme="light">
      {onCompare && <div className="oa-topstrip"><WorkspaceMenu showCompare={isAdmin(user)} /></div>}
      <div className={"shell" + (collapsed ? " collapsed" : "")} style={onCompare ? { gridTemplateColumns: "minmax(0, 1fr)" } : undefined}>
        {onCompare ? null : collapsed ? (
          <nav className="side oa-rail" aria-label="Order Analytics">
            {/* Top: workspace + the open button. Always visible, so the menu can never get stuck closed. */}
            <div className="rail-head">
              <WorkspaceMenu showCompare={isAdmin(user)} compact />
              <button type="button" className="rail-link rail-btn rail-toggle" onClick={() => setCollapsed(false)} aria-label="Open menu" aria-expanded="false" title="Open menu"><Chevron dir="right" /></button>
            </div>
            <span className="rail-sep" />
            {/* Middle: only this part scrolls (on short screens). */}
            <div className="side-scroll">
              <LabelsProvider>
                {nav.filter(([, , , kind]) => kind !== "head").map(([to, label, key]) => (
                  <React.Fragment key={key}>
                    <NavLink to={key === "customers" ? O + "/customers" : to} end={key === "overview"} className={({ isActive }) => "rail-link " + (isActive || (key === "desk" && pathname.startsWith(O + "/shopify-desk")) ? "active" : "")} aria-label={label}
                      onMouseEnter={(e) => showTip(e, tipText(label, key, badges))} onMouseLeave={hideTip} onFocus={(e) => showTip(e, tipText(label, key, badges))} onBlur={hideTip} onClick={hideTip}>
                      <NavIcon k={key} /><Badge keyName={key} badges={badges} dot />
                    </NavLink>
                    {BREAK_AFTER.has(key) && <span className="rail-sep" />}
                  </React.Fragment>
                ))}
              </LabelsProvider>
            </div>
            {tip && <div className="rail-tip" role="tooltip" style={{ top: tip.top, left: tip.left }}>{tip.text}</div>}
            {/* Bottom: always visible. */}
            {switchApp && (
              <div className="rail-foot">
                <span className="rail-sep" />
                <button type="button" className="rail-link rail-btn" onClick={toApps} aria-label="All apps" title="All apps"><AppsIcon /></button>
              </div>
            )}
          </nav>
        ) : (
          <nav className="side" aria-label="Order Analytics">
            <div className="oa-sidehead">
              <WorkspaceMenu showCompare={isAdmin(user)} />
              <button type="button" className="oa-iconbtn" onClick={() => setCollapsed(true)} aria-label="Collapse menu" aria-expanded="true" title="Collapse menu"><Chevron dir="left" /></button>
            </div>
            {/* Only the links scroll; the header above and the sign-out footer below stay in view. */}
            <div className="side-scroll">
              <LabelsProvider>
                {nav.map(([to, label, key, kind]) => (kind === "head" ? (
                  <div key={key} className="side-head" style={{ padding: "10px 10px 4px", fontSize: 11, fontWeight: 700, letterSpacing: ".06em", textTransform: "uppercase", color: "var(--ink-3)" }}>{label}</div>
                ) : (
                  key === "customers" ? <CustomerNames key={key} onPick={closeMenu} /> : <React.Fragment key={key}><NavLink
                    to={to}
                    end={key === "overview"}
                    className={({ isActive }) => `${kind === "sub" ? "sub " : ""}${isActive || (key === "desk" && pathname.startsWith(O + "/shopify-desk")) ? "active" : ""}`}
                    onClick={closeMenu}
                  >
                    <NavIcon k={key} /><span className="nl"><NavLabel text={label} /></span><Badge keyName={key} badges={badges} />
                  </NavLink>{BREAK_AFTER.has(key) && <span className="side-sep" />}</React.Fragment>
                )))}
              </LabelsProvider>
            </div>
            {wh ? <WholesaleSyncNote /> : isAdmin(user) && <SyncNote />}
            <div className="oa-foot">
              <div className="oa-me"><span className="oa-me-av" aria-hidden="true">{String(user.name || "?").trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join("").toUpperCase()}</span><span className="oa-me-t"><b>{user.name}</b><small>{roleText}</small></span></div>
              {switchApp && <a href="#apps" onClick={toApps}>← All apps</a>}
              <a href="#out" onClick={(e) => { e.preventDefault(); logout(); }}>Sign out</a>
            </div>
          </nav>
        )}
        <div className="main">
          <RouteBoundary>
            <Suspense fallback={<PageLoader />}>
              {wh ? (
                <Routes>
                  <Route path="/" element={<WholesaleOverview />} />
                  <Route path="/shopify-desk/*" element={guard("desk", <ShopifyDesk />)} />
                  <Route path="/customers" element={guard("customers", <WholesaleCustomers />)} />
                  <Route path="/customers/:key" element={guard("customers", <WholesaleCustomers />)} />
                  <Route path="*" element={<Navigate to={O} replace />} />
                </Routes>
              ) : (
              <Routes>
                <Route path="/" element={<Overview />} />
                <Route path="/team-performance" element={guard("team", <TeamDashboard />)} />
                <Route path="/trends" element={guard("trends", <Trends />)} />
                <Route path="/payment-mode" element={guard("payment", <PaymentMode />)} />
                <Route path="/campaigns" element={guard("campaigns", <Campaigns />)} />
                <Route path="/reasons" element={guard("reasons", <Reasons />)} />
                <Route path="/shopify-desk/*" element={guard("desk", <ShopifyDesk />)} />
                <Route path="/desk-overview" element={guard("deskOverview", <Desk title="Desk overview"><DeskOverview /></Desk>)} />
                <Route path="/order-funnel" element={guard("deskFunnel", <Desk title="Order funnel"><OrderFunnel /></Desk>)} />
                <Route path="/shopify-orders" element={guard("deskOrders", <Desk title="Shopify orders"><DeskOrders /></Desk>)} />
                <Route path="/order-analysis" element={guard("deskAnalysis", <Desk title="Order analysis"><OrderAnalysis /></Desk>)} />
                <Route path="/ndr" element={guard("ndr", <NdrPage />)} />
                <Route path="/rto" element={guard("rto", <RtoPage />)} />
                <Route path="/inventory" element={guard("inventory", <Inventory />)} />
                <Route path="/weight-discrepancy" element={guard("weight", <WeightPage />)} />
                <Route path="/issues" element={guard("issues", <Issues />)} />
                <Route path="/settings" element={guard("settings", <Settings />)} />
                <Route path="/compare" element={isAdmin(user) ? <Compare /> : <Navigate to={O} replace />} />
                <Route path="*" element={<Navigate to={O} replace />} />
              </Routes>
              )}
            </Suspense>
          </RouteBoundary>
        </div>
      </div>
    </div>
  );
}

// Opens Order Analytics once the hub's sign-in has been exchanged for an Order Analytics session.
function Gate() {
  const { user, loading, slow, error, retry } = useStaff();
  const { logout } = useAuth();
  const navigate = useNavigate();
  const { brand, pick } = React.useContext(BrandCtx);
  if (loading) return <LoadingScreen app="orders" message={slow ? undefined : "Opening Order Analytics"} slow={slow} />;
  if (!user) {
    return (
      <div className="auth-loading">
        <Logo size={56} className="auth-logo" />
        <div className="auth-loading-text">Couldn't open {getBrand().label}</div>
        <div className="auth-loading-hint">{error?.message || "Something went wrong."}</div>
        <div style={{ display: "flex", gap: 8, marginTop: 16 }}>
          <button type="button" onClick={retry}>Try again</button>
          {brand !== BRANDS[0].id && <button type="button" onClick={() => pick(BRANDS[0].id)}>Open {BRANDS[0].label}</button>}
          <button type="button" onClick={() => { sessionStorage.removeItem("hubChosen"); navigate("/hub"); }}>Back to apps</button>
          <button type="button" onClick={logout}>Sign out</button>
        </div>
      </div>
    );
  }
  return <Shell user={user} />;
}

export default function OrdersApp() {
  const [brand, setBrand] = useState(getBrandId);
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const pick = (id) => {
    if (id === getBrandId() && pathname !== O + "/compare") return; // already on that workspace (leaving Compare is not "already")
    setBrandId(id); // the data layer (api.js) reads this, so it is set before anything below re-mounts
    setBrand(id);
    // Pages of one workspace may not exist for the other (a team-only desk page, say): start from its home.
    if (pathname !== O) navigate(O, { replace: true });
  };
  const value = useMemo(() => ({ brand, pick }), [brand]); // eslint-disable-line react-hooks/exhaustive-deps
  // key={brand}: everything below (sign-in, filters, every screen's data) starts fresh for the workspace that was picked.
  return (
    <BrandCtx.Provider value={value}>
      <StaffProvider key={brand}>
        <FilterProvider key={brand}>
          <Gate />
        </FilterProvider>
      </StaffProvider>
    </BrandCtx.Provider>
  );
}
