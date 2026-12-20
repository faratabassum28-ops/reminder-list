import React, { useEffect, useState } from 'react';
import { NavLink, Navigate, Route, Routes } from 'react-router-dom';
import { api, useApi } from '../../api.js';
import { useToast } from '../../deskUi.jsx';
import { useStaff } from '../../staff.jsx';
import { hasRole, isAdmin, rolesOf, useNow } from '../../flowUi.js';
import { isWholesale } from '../../brand.js';
import { deskHome } from './deskHome.js';
import { Info, LabelsProvider, notifyDesk, useDeskCounts, useLabels } from './shared.jsx';
import { ConfirmQueue, PendingQueue } from './DeskQueue.jsx';
import { PartialPaid, CancelledOrders } from './DeskLists.jsx';
import DispatchBoard from './DispatchBoard.jsx';
import TransitOrders from './TransitOrders.jsx';
import HoldOrders from './HoldOrders.jsx';
import PartialPayQueue from './PartialPayQueue.jsx';
import CancelQueue from './CancelQueue.jsx';
import RefundQueue from './RefundQueue.jsx';
import DeskSettings from './DeskSettings.jsx';
import DeskSearch from './DeskSearch.jsx';
import NdrPage from '../courier/NdrPage.jsx';

// Every desk page (Confirm, Pending, Dispatch, More = In transit / Partial / Cancelled, Settings) is a tab inside the Shopify desk page. The sidebar has one "Shopify desk" link.
// The On hold count is the server's whole-desk number on every page (a page that filters by service or person used to overwrite it).
// This list says who may open which page; the sidebar and the routes below both follow it.
function tabsFor(user, c, L, heldSeen, ndr) {
  const n = (v) => (v ? v : null);
  const ALL = ['admin', 'confirmation', 'packing'];
  const all = [
    ['confirm', L('tabConfirm'), c && n(c.confirm.total), ['admin', 'confirmation'], c && c.confirm.due],
    ['ndr', 'NDR', ndr && n(ndr.due || ndr.open), ALL, ndr && ndr.due],
    ['pending', L('tabPending'), c && n(c.pending.total), ['admin', 'confirmation'], c && c.pending.due],
    ['cancelq', L('tabCancelq'), c && n(c.cancelq), ['admin', 'confirmation'], c && c.cancelq],
    ['partialq', L('tabPartialq'), c && n(c.partialq && c.partialq.total), ['admin', 'confirmation']],
    ['refundq', L('tabRefundq'), c && n(c.refundq), ['admin', 'confirmation']],
    ['dispatch', L('tabDispatch'), c && n(c.dispatch), ['admin', 'packing'], c && c.dispatchSteps && c.dispatchSteps.overdue],
    ['hold', 'On hold', n(c && c.hold != null ? c.hold : c && c.dispatchSteps && c.dispatchSteps.hold != null ? c.dispatchSteps.hold : heldSeen), ['admin', 'packing']],
    ['more', 'Closed & shipped', null, ALL],
    ['settings', L('tabSettings'), null, ['admin']],
  ];
  const mine = rolesOf(user);
  // Wholesale: the desk is the Dispatch queue and nothing else (the same 4 steps).
  if (isWholesale()) return all.filter((t) => t[0] === 'dispatch' && t[3].some((r) => mine.includes(r)));
  return all.filter((t) => t[3].some((r) => mine.includes(r)));
}

export { deskHome };

// "More …" holds the three lists that are only looked up now and then: In-transit, Partial paid and Cancelled orders.
function moreTabs(user, c, L) {
  const n = (v) => (v ? v : null);
  const ALL = ['admin', 'confirmation', 'packing'];
  const all = [
    ['transit', L('tabTransit'), c && n(c.dispatched), ALL],
    ['partial', L('tabPartial'), c && n(c.partial), ['admin', 'confirmation']],
    ['cancelled', L('tabCancelled'), c && n(c.cancelled), ['admin', 'confirmation']],
  ];
  const mine = rolesOf(user);
  return all.filter((t) => t[3].some((r) => mine.includes(r)));
}

function More({ user, counts, L }) {
  const subs = moreTabs(user, counts, L);
  const allowed = new Set(subs.map((t) => t[0]));
  const pages = { transit: <TransitOrders />, partial: <PartialPaid />, cancelled: <CancelledOrders /> };
  const guard = (key) => (allowed.has(key) ? pages[key] : <Navigate to={`/orders/shopify-desk/more/${subs[0][0]}`} replace />);
  return (
    <>
      <nav className="sd-subtabs" aria-label="More desk pages">
        {subs.map(([key, label, count]) => (
          <NavLink key={key} to={`/orders/shopify-desk/more/${key}`} className={({ isActive }) => (isActive ? 'on' : '')}>
            {label}{count ? <span className="sd-count" title={`${count} orders`}>{count}</span> : null}
          </NavLink>
        ))}
      </nav>
      <Routes>
        <Route path="transit" element={guard('transit')} />
        <Route path="partial" element={guard('partial')} />
        <Route path="cancelled" element={guard('cancelled')} />
        <Route path="*" element={<Navigate to={`/orders/shopify-desk/more/${subs[0][0]}`} replace />} />
      </Routes>
    </>
  );
}

function Refresh({ stamp }) {
  const [busy, setBusy] = useState(false);
  const [toast, show] = useToast();
  const wholesale = isWholesale();
  const now = useNow(30000);
  const go = async () => {
    setBusy(true);
    try {
      if (wholesale) { // Wholesale orders come from the sheet, not from Shopify
        const w = await api.post('/wholesale/sync'); notifyDesk(); window.dispatchEvent(new Event('desk-refresh'));
        show(w.queuedNow ? `${w.queuedNow} new order${w.queuedNow === 1 ? '' : 's'} added.` : 'Sheet checked. No new orders.');
        return;
      }
      const r = await api.post('/desk/refresh'); notifyDesk(); window.dispatchEvent(new Event('desk-refresh')); show(r.added ? `${r.added} new order${r.added === 1 ? '' : 's'} added.` : 'Shopify checked. No new orders.'); }
    catch (e) { show(e.message, 'err'); } finally { setBusy(false); }
  };
  const mins = Math.max(0, Math.floor((now - stamp) / 60000));
  const ago = mins < 1 ? 'just now' : mins < 60 ? `${mins} min ago` : `${Math.floor(mins / 60)} h ago`;
  const what = wholesale ? 'Refresh from sheet' : 'Refresh from Shopify';
  return (
    <>
      <span className="sd-fresh" aria-live="polite">{busy ? (wholesale ? 'Reading the sheet…' : 'Checking Shopify…') : `Updated ${ago}`}</span>
      <button type="button" className={`oa-iconbtn sd-refresh ${busy ? 'spin' : ''}`} onClick={go} disabled={busy} title={what} aria-label={what}>
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M13.5 8a5.5 5.5 0 1 1-1.7-4M13.5 2.5v3h-3" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
      {toast}
    </>
  );
}

export default function ShopifyDesk() { return <LabelsProvider><DeskInner /></LabelsProvider>; }

function DeskInner() {
  const { user } = useStaff();
  const { L } = useLabels();
  const counts = useDeskCounts();
  const [heldSeen, setHeldSeen] = useState(null); // live count sent by the Dispatch and On hold pages
  useEffect(() => { const on = (e) => setHeldSeen(e.detail); window.addEventListener('desk-hold-count', on); return () => window.removeEventListener('desk-hold-count', on); }, []);
  const ndrCases = useApi('/desk/cases/counts');
  useEffect(() => { const on = () => ndrCases.reload(); window.addEventListener('desk-changed', on); const t = setInterval(() => { if (!document.hidden) ndrCases.reload(); }, 60000); return () => { window.removeEventListener('desk-changed', on); clearInterval(t); }; }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const tabs = tabsFor(user, counts, L, heldSeen, ndrCases.data && ndrCases.data.ndr);
  const allowed = new Set(tabs.map((t) => t[0]));
  if (isWholesale() && allowed.has('dispatch')) allowed.add('hold'); // held orders are reached from the Dispatch queue ("N on hold"), not from a tab
  const guard = (key, el) => (allowed.has(key) ? el : <Navigate to={deskHome(user)} replace />);
  const tabsRef = React.useRef(null);
  useEffect(() => { const el = tabsRef.current && tabsRef.current.querySelector('a.on'); if (el && el.scrollIntoView) el.scrollIntoView({ inline: 'nearest', block: 'nearest' }); }, [window.location.pathname]);
  const [stamp, setStamp] = useState(() => Date.now());
  useEffect(() => { if (counts) setStamp(Date.now()); }, [counts]);
  return (
    <div className="sd">
      <h1 className="sr-only">{L('deskTitle')}</h1>
      <div className="sd-top slim">
        {!isWholesale() && <DeskSearch />}
        <span className="grow" />
        <Refresh stamp={stamp} />
        <Info label="About the desk" align="right">{isWholesale() ? 'Wholesale orders from the sheet join the Dispatch queue at the first step. The packing team works them through the same four steps as a Shopify order: Generate label, Create manifest, Pack Orders, Handover Orders.' : L('deskSubtitle')}</Info>
      </div>
      <nav className="sd-tabs" aria-label="Shopify desk pages" ref={tabsRef}>
        {tabs.map(([key, label, count, , hot]) => (key === 'settings' ? (
          <NavLink key={key} to={`/orders/shopify-desk/${key}`} className={({ isActive }) => `sd-tab-gear ${isActive ? 'on' : ''}`} title="Desk settings" aria-label="Desk settings">
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="2.2" fill="none" stroke="currentColor" strokeWidth="1.4" /><path d="M8 1.5v1.8M8 12.7v1.8M1.5 8h1.8M12.7 8h1.8M3.4 3.4l1.3 1.3M11.3 11.3l1.3 1.3M12.6 3.4l-1.3 1.3M4.7 11.3l-1.3 1.3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
            <span className="sd-gear-label">Desk settings</span>
          </NavLink>
        ) : (
          <NavLink key={key} to={`/orders/shopify-desk/${key}`} className={({ isActive }) => (isActive ? 'on' : '')}>
            {label}{count ? <span className="sd-count" title={`${count} open`}>{count}</span> : null}{hot ? <i className="tab-dot" title={`${hot} ${key === 'dispatch' ? 'overdue' : key === 'cancelq' ? 'waiting for a decision' : key === 'ndr' ? 'NDR calls due now' : 'due now'}`} aria-label={`${hot} need attention`} /> : null}
          </NavLink>
        )))}
      </nav>
      <Routes>
        {/* old bookmarks to the four pages that moved to the sidebar */}
        <Route path="overview" element={<Navigate to="/orders/desk-overview" replace />} />
        <Route path="funnel" element={<Navigate to="/orders/order-funnel" replace />} />
        <Route path="orders" element={<Navigate to="/orders/shopify-orders" replace />} />
        <Route path="analysis" element={<Navigate to="/orders/order-analysis" replace />} />
        <Route path="confirm" element={guard('confirm', <ConfirmQueue />)} />
        <Route path="pending" element={guard('pending', <PendingQueue />)} />
        <Route path="ndr" element={guard('ndr', <NdrPage embedded />)} />
        <Route path="cancelq" element={guard('cancelq', <CancelQueue />)} />
        <Route path="partialq" element={guard('partialq', <PartialPayQueue />)} />
        <Route path="refundq" element={guard('refundq', <RefundQueue />)} />
        <Route path="dispatch" element={guard('dispatch', <DispatchBoard />)} />
        <Route path="hold" element={guard('hold', <HoldOrders />)} />
        <Route path="more/*" element={guard('more', <More user={user} counts={counts} L={L} />)} />
        {/* old bookmarks to the three pages that now live under More */}
        <Route path="transit" element={<Navigate to="/orders/shopify-desk/more/transit" replace />} />
        <Route path="partial" element={<Navigate to="/orders/shopify-desk/more/partial" replace />} />
        <Route path="cancelled" element={<Navigate to="/orders/shopify-desk/more/cancelled" replace />} />
        <Route path="settings" element={guard('settings', <DeskSettings />)} />
        <Route path="*" element={<Navigate to={deskHome(user)} replace />} />
      </Routes>
    </div>
  );
}
