import React, { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import Logo from "../components/Logo.jsx";
import WorkshopLogo from "../components/WorkshopLogo.jsx";
import TicketsLogo from "../components/TicketsLogo.jsx";
import OrdersLogo from "../components/OrdersLogo.jsx";
import CertificatesLogo from "../components/CertificatesLogo.jsx";
import { useTheme } from "../context/ThemeContext.jsx";
import SchoolBrand from "../components/SchoolLogo.jsx";
import { useAuth } from "../context/AuthContext.jsx";
import { api } from "../api.js";
import { api as ordersApi } from "../orders/api.js";
import { certApi } from "../certificates/api.js";
import { api as emiApi } from "../emi/api.js";
import EmiLogo from "../components/EmiLogo.jsx";
import LeadFmsLogo from "../components/LeadFmsLogo.jsx";
import SalesFmsLogo from "../components/SalesFmsLogo.jsx";
import HelpSlipLogo from "../components/HelpSlipLogo.jsx";
import AttendanceLogo from "../components/AttendanceLogo.jsx";
import NewOrderLogo from "../components/NewOrderLogo.jsx";
import CompanyPulse from "./CompanyPulse.jsx";
import { canViewCompany } from "../utils/companyView.js";
import "./hub.css";

const greeting = () => {
  const h = Number(new Intl.DateTimeFormat("en-GB", { hour: "numeric", hour12: false, timeZone: "Asia/Kolkata" }).format(new Date()));
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
};

export default function Hub() {
  const { user, logout, isAdmin, isCertAdmin, hasReminder, hasWorkshop, hasTickets, hasOrders, hasCertificates, hasEmi, hasLeadFms, hasSalesFms, hasHelpSlip, hasAttendance, hasNewOrder } = useAuth();
  const navigate = useNavigate();
  const [wsStats, setWsStats] = useState(null);
  const [remStats, setRemStats] = useState(null);
  const [tkCount, setTkCount] = useState(null);
  const [hsCount, setHsCount] = useState(null);
  const [orderCount, setOrderCount] = useState(null);
  const [certSummary, setCertSummary] = useState(null);
  const [atCount, setAtCount] = useState(null);
  const [emiPulse, setEmiPulse] = useState(null);

  // Light "what's waiting for you" numbers on each card. Failures are silent —
  // the chooser must always open, even if a stat can't load.
  useEffect(() => {
    if (hasWorkshop) api.wsStats().then(setWsStats).catch(() => {});
    if (hasReminder) api.getMyPerformance?.().then(setRemStats).catch(() => {});
    if (hasTickets) api.getTicketCount().then(setTkCount).catch(() => {});
    if (hasHelpSlip) api.getHelpSlipCount().then(setHsCount).catch(() => {});
    if (hasAttendance) api.att("/count").then(setAtCount).catch(() => {});
    if (hasOrders) ordersApi.get("/desk/counts").then(setOrderCount).catch(() => {});
    if (hasCertificates) certApi.summary().then(setCertSummary).catch(() => {});
    if (hasEmi) emiApi.get("/pulse").then(setEmiPulse).catch(() => {});
  }, []);

  const open = (to) => {
    sessionStorage.setItem("hubChosen", "1");
    navigate(to);
  };

  const { theme, toggleTheme } = useTheme();
  const first = (user?.name || "").split(" ")[0];

  return (
    <div className="hub">
      <div className="hub-glow" aria-hidden="true" />
      <header className="hub-top">
        <SchoolBrand size={40} tone="dark" />
        <div className="hub-user">
          <span className="hub-user-name">{user?.name}</span>
          <span className="hub-user-role">{isAdmin ? "Admin" : "Member"}</span>
        </div>
        {isAdmin && <button type="button" className="hub-ghost" onClick={() => navigate("/admin/apps")} title="Apps, people, roles and settings for all apps (admins only)">⚙ Admin settings</button>}
        <button type="button" className="hub-ghost" onClick={toggleTheme} aria-label="Toggle theme">
          {theme === "dark" ? "☀ Light" : "☾ Dark"}
        </button>
        <button type="button" className="hub-ghost" onClick={logout}>Sign out</button>
      </header>

      <main className={"hub-main" + (canViewCompany(user) ? " hub-main-wide" : "")}>
        <h1 className="hub-title">{greeting()}{first ? `, ${first}` : ""}.</h1>
        <p className="hub-sub">Where would you like to work today?</p>

        {/* Company-wide Team Performance: only Nitin (company manager) and Fara see this; the server checks as well. */}
        {canViewCompany(user) && <CompanyPulse onOpen={open} />}

        <div className="hub-grid">
          {hasReminder && <button type="button" className="hub-card hub-card-reminder" onClick={() => open("/")}>
            <div className="hub-card-head">
              <Logo size={54} />
              <span className="hub-card-arrow" aria-hidden="true">→</span>
            </div>
            <h2>Reminder List</h2>
            <p>Recurring tasks, doers, the Master log and Team Performance.</p>
            <ul className="hub-card-points">
              <li>Master &amp; Task List</li>
              <li>Team Performance &amp; Submission Log</li>
              <li>Messages &amp; MySoul Assistant</li>
            </ul>
            <div className="hub-card-foot">
              {remStats ? <span className="hub-pill">Your work is live</span> : <span className="hub-pill hub-pill-quiet">Open</span>}
            </div>
          </button>}

          {hasWorkshop && <button type="button" className="hub-card hub-card-workshop" onClick={() => open("/workshops")}>
            <div className="hub-card-head">
              <WorkshopLogo size={54} />
              <span className="hub-card-arrow" aria-hidden="true">→</span>
            </div>
            <h2>Workshop PMS</h2>
            <p>Plan workshops, get them approved, and run each one's fixed task list to launch.</p>
            <ul className="hub-card-points">
              <li>New workshop &amp; approvals</li>
              <li>Fixed task lists (UTW · ICP · R12 · THW)</li>
              <li>Launch Verification hand-off</li>
            </ul>
            <div className="hub-card-foot">
              {isAdmin && wsStats?.pendingApproval > 0 && (
                <span className="hub-pill hub-pill-alert">{wsStats.pendingApproval} awaiting your approval</span>
              )}
              {wsStats?.myOverdue > 0 && <span className="hub-pill hub-pill-bad">{wsStats.myOverdue} of your tasks overdue</span>}
              {wsStats && !wsStats.myOverdue && !(isAdmin && wsStats.pendingApproval > 0) && (
                <span className="hub-pill">{wsStats.myOpen} open task{wsStats.myOpen === 1 ? "" : "s"} for you</span>
              )}
              {!wsStats && <span className="hub-pill hub-pill-quiet">Open</span>}
            </div>
          </button>}

          {hasTickets && <button type="button" className="hub-card hub-card-tickets" onClick={() => open("/tickets")}>
            <div className="hub-card-head">
              <TicketsLogo size={54} />
              <span className="hub-card-arrow" aria-hidden="true">→</span>
            </div>
            <h2>Help Tickets</h2>
            <p>Raise a problem to a teammate and track it until it's resolved.</p>
            <ul className="hub-card-points">
              <li>Raise a ticket to any doer</li>
              <li>Your inbox — only you see tickets sent to you</li>
              {isAdmin && <li>Tickets Raised overview (admin)</li>}
            </ul>
            <div className="hub-card-foot">
              {tkCount?.inbox > 0 && <span className="hub-pill hub-pill-bad">{tkCount.inbox} waiting on you</span>}
              {isAdmin && tkCount?.open > 0 && <span className="hub-pill hub-pill-alert">{tkCount.open} open across the team</span>}
              {tkCount && !tkCount.inbox && !(isAdmin && tkCount.open > 0) && <span className="hub-pill">Nothing waiting on you</span>}
              {!tkCount && <span className="hub-pill hub-pill-quiet">Open</span>}
            </div>
          </button>}
          {hasOrders && <button type="button" className="hub-card hub-card-orders" onClick={() => open("/orders")}>
            <div className="hub-card-head">
              <OrdersLogo size={54} />
              <span className="hub-card-arrow" aria-hidden="true">→</span>
            </div>
            <h2>Order Analytics</h2>
            <p>Confirm, dispatch and track every Shopify order, with live Sheet, Shopify and Shipway data.</p>
            <ul className="hub-card-points">
              <li>Shopify desk · confirm &amp; dispatch queues</li>
              <li>NDR · RTO · Weight discrepancy</li>
              <li>Overview, Trends &amp; Team Performance</li>
            </ul>
            <div className="hub-card-foot">
              {orderCount?.confirm?.due + orderCount?.pending?.due > 0 && (
                <span className="hub-pill hub-pill-bad">{orderCount.confirm.due + orderCount.pending.due} call{orderCount.confirm.due + orderCount.pending.due === 1 ? "" : "s"} due now</span>
              )}
              {orderCount?.confirm?.total + orderCount?.pending?.total > 0 && !(orderCount.confirm.due + orderCount.pending.due > 0) && (
                <span className="hub-pill hub-pill-alert">{orderCount.confirm.total + orderCount.pending.total} to confirm</span>
              )}
              {orderCount?.dispatch > 0 && <span className="hub-pill hub-pill-alert">{orderCount.dispatch} to dispatch</span>}
              {orderCount && !(orderCount.confirm?.total + orderCount.pending?.total > 0) && !(orderCount.dispatch > 0) && <span className="hub-pill">All caught up</span>}
              {!orderCount && <span className="hub-pill hub-pill-quiet">Open</span>}
            </div>
          </button>}
          {hasCertificates && <button type="button" className="hub-card hub-card-certificates" onClick={() => open("/certificates")}>
            <div className="hub-card-head">
              <CertificatesLogo size={54} />
              <span className="hub-card-arrow" aria-hidden="true">→</span>
            </div>
            <h2>Certificate Studio</h2>
            <p>Upload a blank certificate once, then issue named, dated PNG / PDF certificates for one student or a whole batch.</p>
            <ul className="hub-card-points">
              <li>Name &amp; date placed perfectly, every time</li>
              <li>Bulk issue as a ZIP · one certificate per student</li>
              <li>{isCertAdmin ? "Approve change requests" : "Request corrections from an admin"}</li>
            </ul>
            <div className="hub-card-foot">
              {isCertAdmin && certSummary?.pending > 0 && <span className="hub-pill hub-pill-alert">{certSummary.pending} change request{certSummary.pending === 1 ? "" : "s"} awaiting you</span>}
              {!isCertAdmin && certSummary?.pending > 0 && <span className="hub-pill hub-pill-alert">{certSummary.pending} of your requests pending</span>}
              {certSummary && !(certSummary.pending > 0) && <span className="hub-pill">{certSummary.issuedThisMonth} issued this month</span>}
              {!certSummary && <span className="hub-pill hub-pill-quiet">Open</span>}
            </div>
          </button>}
          {hasEmi && <button type="button" className="hub-card hub-card-emi" onClick={() => open("/emi")}>
            <div className="hub-card-head">
              <EmiLogo size={54} />
              <span className="hub-card-arrow" aria-hidden="true">→</span>
            </div>
            <h2>EMI Manager</h2>
            <p>Fees, EMI schedules and payments for every SUPER and RGM student, by program and batch, with reminders and payment verification.</p>
            <ul className="hub-card-points">
              <li>EMI tracker · overdue and due today at a glance</li>
              <li>Record payments with proof, receipts and audit trail</li>
              <li>Team Performance (calls and collections) and Google Sheet backups</li>
            </ul>
            <div className="hub-card-foot">
              {emiPulse?.overdue > 0 && <span className="hub-pill hub-pill-alert">{emiPulse.overdue} overdue</span>}
              {emiPulse?.due_today > 0 && <span className="hub-pill">{emiPulse.due_today} due today</span>}
              {emiPulse?.unverified > 0 && <span className="hub-pill">{emiPulse.unverified} to verify</span>}
              {emiPulse && !(emiPulse.overdue > 0) && !(emiPulse.due_today > 0) && !(emiPulse.unverified > 0) && <span className="hub-pill">All caught up</span>}
              {!emiPulse && <span className="hub-pill hub-pill-quiet">Open</span>}
            </div>
          </button>}
          {hasLeadFms && <button type="button" className="hub-card hub-card-leadfms" onClick={() => open("/lead-fms")}>
            <div className="hub-card-head">
              <LeadFmsLogo size={54} />
              <span className="hub-card-arrow" aria-hidden="true">→</span>
            </div>
            <h2>Lead FMS</h2>
            <p>Every workshop lead, assigned to a caller, with timed follow-ups, attendee calls, bookings and Razorpay payments.</p>
            <ul className="hub-card-points">
              <li>Today and delayed follow-ups per caller</li>
              <li>Day 1 / Day 2 attendee calls and attendance</li>
              <li>Daily board, team performance and reports</li>
            </ul>
            <div className="hub-card-foot"><span className="hub-pill hub-pill-quiet">Open</span></div>
          </button>}
          {hasSalesFms && <button type="button" className="hub-card hub-card-salesfms" onClick={() => open("/sales-fms")}>
            <div className="hub-card-head">
              <SalesFmsLogo size={54} />
              <span className="hub-card-arrow" aria-hidden="true">→</span>
            </div>
            <h2>Sales FMS</h2>
            <p>Sales leads and closers with follow-up tasks, bookings and an enrollments and revenue dashboard from the Students Records sheet.</p>
            <ul className="hub-card-points">
              <li>Follow-ups and callbacks per closer</li>
              <li>Programs, best periods and closer performance</li>
              <li>Revenue and collections, refreshed every morning</li>
            </ul>
            <div className="hub-card-foot"><span className="hub-pill hub-pill-quiet">Open</span></div>
          </button>}
          {hasHelpSlip && <button type="button" className="hub-card hub-card-helpslip" onClick={() => open("/help-slip")}>
            <div className="hub-card-head">
              <HelpSlipLogo size={54} />
              <span className="hub-card-arrow" aria-hidden="true">→</span>
            </div>
            <h2>Help Slip</h2>
            <p>Raise a query to a teammate with your best solutions. It's posted to the #help-slip channel and tracked until it's resolved.</p>
            <ul className="hub-card-points">
              <li>Submit a slip to any doer, with up to 3 solutions</li>
              <li>Your inbox — only you see slips raised to you</li>
              {isAdmin && <li>All Help Slips overview (admin)</li>}
            </ul>
            <div className="hub-card-foot">
              {hsCount?.inbox > 0 && <span className="hub-pill hub-pill-bad">{hsCount.inbox} waiting on you</span>}
              {isAdmin && hsCount?.open > 0 && <span className="hub-pill hub-pill-alert">{hsCount.open} open across the team</span>}
              {hsCount && !hsCount.inbox && !(isAdmin && hsCount.open > 0) && <span className="hub-pill">Nothing waiting on you</span>}
              {!hsCount && <span className="hub-pill hub-pill-quiet">Open</span>}
            </div>
          </button>}
          {hasAttendance && <button type="button" className="hub-card hub-card-attendance" onClick={() => open("/attendance")}>
            <div className="hub-card-head">
              <AttendanceLogo size={54} />
              <span className="hub-card-arrow" aria-hidden="true">→</span>
            </div>
            <h2>{user.role === "admin" || user.attendanceRoles?.includes("coordinator") ? "Attendance" : "Raise Leave Dashboard"}</h2>
            <p>Daily attendance, leave requests and approvals, company holidays, and the monthly salary sheet, in one place.</p>
            <ul className="hub-card-points">
              <li>Raise leave and see your Extra Holiday and Short Leave balance</li>
              <li>Team Leaders approve; the Coordinator marks the daily grid</li>
              {isAdmin && <li>Lock the month and download the salary sheet (admin)</li>}
            </ul>
            <div className="hub-card-foot">
              {atCount?.pending > 0 && <span className="hub-pill hub-pill-bad">{atCount.pending} leave {atCount.pending === 1 ? "request" : "requests"} to approve</span>}
              {atCount?.toMark > 0 && <span className="hub-pill hub-pill-alert">{atCount.toMark} still to mark today</span>}
              {atCount?.balance?.eligible && <span className="hub-pill">Extra Holiday {atCount.balance.EH.left} · Short Leave {atCount.balance.SL.left} left</span>}
              {atCount && !atCount.pending && !atCount.toMark && !atCount.balance?.eligible && <span className="hub-pill">Nothing waiting on you</span>}
              {!atCount && <span className="hub-pill hub-pill-quiet">Open</span>}
            </div>
          </button>}
          {hasNewOrder && <button type="button" className="hub-card hub-card-neworder" onClick={() => open("/new-order")}>
            <div className="hub-card-head">
              <NewOrderLogo size={54} />
              <span className="hub-card-arrow" aria-hidden="true">→</span>
            </div>
            <h2>New Order FMS</h2>
            <p>Every new booking, from onboarding calls to payment verification and balance follow-ups.</p>
            <ul className="hub-card-points">
              <li>Today's and overdue calls per step</li>
              <li>Due, old payment and batch shifting</li>
              <li>Referrals and accountability calls</li>
            </ul>
            <div className="hub-card-foot"><span className="hub-pill hub-pill-quiet">Open</span></div>
          </button>}
        </div>
      </main>
    </div>
  );
}
