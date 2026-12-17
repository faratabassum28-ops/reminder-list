import React, { useEffect, useState } from 'react';
import { NavLink, Navigate, Route, Routes } from 'react-router-dom';
import { api } from '../../api.js';
import { useToast } from '../../deskUi.jsx';
import { useStaff } from '../../staff.jsx';
import { hasRole, isAdmin, rolesOf } from '../../flowUi.js';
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

// Every desk page (Confirm, Pending, Dispatch, More = In transit / Partial / Cancelled, Settings) is a tab inside the Shopify desk page. The sidebar has one "Shopify desk" link.
// This list says who may open which page; the sidebar and the routes below both follow it.
function tabsFor(user, c, L, heldSeen) {
  const n = (v) => (v ? v : null);
  const ALL = ['admin', 'confirmation', 'packing'];
  const all = [
    ['confirm', L('tabConfirm'), c && n(c.confirm.total), ['admin', 'confirmation'], c && c.confirm.due],
    ['pending', L('tabPending'), c && n(c.pending.total), ['admin', 'confirmation'], c && c.pending.due],
    ['cancelq', L('tabCancelq'), c && n(c.cancelq), ['admin', 'confirmation'], c && c.cancelq],
    ['partialq', L('tabPartialq'), c && n(c.partialq && c.partialq.total), ['admin', 'confirmation']],
    ['refundq', L('tabRefundq'), c && n(c.refundq), ['admin', 'confirmation']],
    ['dispatch', L('tabDispatch'), c && n(c.dispatch), ['admin', 'packing'], c && c.dispatchSteps && c.dispatchSteps.overdue],
    ['hold', 'On hold', n(heldSeen != null ? heldSeen : c && (c.hold != null ? c.hold : c.dispatchSteps && c.dispatchSteps.hold)), ['admin', 'packing']],
    ['more', 'More …', null, ALL],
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

function Refresh() {
  const [busy, setBusy] = useState(false);
  const [toast, show] = useToast();
  const wholesale = isWholesale();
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
  return <><button className="btn ghost" onClick={go} disabled={busy}>{wholesale ? (busy ? 'Reading the sheet…' : 'Refresh from sheet') : (busy ? 'Checking Shopify…' : 'Refresh from Shopify')}</button>{toast}</>;
}

export default function ShopifyDesk() { return <LabelsProvider><DeskInner /></LabelsProvider>; }

function DeskInner() {
  const { user } = useStaff();
  const { L } = useLabels();
  const counts = useDeskCounts();
  const [heldSeen, setHeldSeen] = useState(null); // live count sent by the Dispatch and On hold pages
  useEffect(() => { const on = (e) => setHeldSeen(e.detail); window.addEventListener('desk-hold-count', on); return () => window.removeEventListener('desk-hold-count', on); }, []);
  const tabs = tabsFor(user, counts, L, heldSeen);
  const allowed = new Set(tabs.map((t) => t[0]));
  if (isWholesale() && allowed.has('dispatch')) allowed.add('hold'); // held orders are reached from the Dispatch queue ("N on hold"), not from a tab
  const guard = (key, el) => (allowed.has(key) ? el : <Navigate to={deskHome(user)} replace />);
  return (
    <div className="sd">
      <div className="sd-top">
        <div className="sd-titleline">
          <h1>{L('deskTitle')}</h1>
          <Info>{isWholesale() ? 'Wholesale orders from the sheet join the Dispatch queue at the first step. The packing team works them through the same four steps as a Shopify order: Generate label, Create manifest, Pack Orders, Handover Orders.' : L('deskSubtitle')}</Info>
          {!isWholesale() && <DeskSearch />}
        </div>
        <Refresh />
      </div>
      <nav className="sd-tabs" aria-label="Shopify desk pages">
        {tabs.map(([key, label, count, , hot]) => (
          <NavLink key={key} to={`/orders/shopify-desk/${key}`} className={({ isActive }) => (isActive ? 'on' : '')}>
            {label}{count ? <span className={`sd-count ${hot ? 'hot' : ''}`} title={hot ? `${hot} due now` : `${count} open`}>{hot || count}</span> : null}
          </NavLink>
        ))}
      </nav>
      <Routes>
        {/* old bookmarks to the four pages that moved to the sidebar */}
        <Route path="overview" element={<Navigate to="/orders/desk-overview" replace />} />
        <Route path="funnel" element={<Navigate to="/orders/order-funnel" replace />} />
        <Route path="orders" element={<Navigate to="/orders/shopify-orders" replace />} />
        <Route path="analysis" element={<Navigate to="/orders/order-analysis" replace />} />
        <Route path="confirm" element={guard('confirm', <ConfirmQueue />)} />
        <Route path="pending" element={guard('pending', <PendingQueue />)} />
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
