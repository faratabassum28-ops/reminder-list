import React, { useEffect, useMemo, useState } from 'react';
import { tidyName } from './deskKit.jsx';
import { api, useApi } from '../../api.js';
import { Loading } from '../../components.jsx';
import { Sheet, useToast } from '../../deskUi.jsx';
import { useAutoRefresh, fmtWhen } from '../../flowUi.js';
import { inr } from '../../format.js';
import { can, useStaff } from '../../staff.jsx';
import { fmtPhone, Empty, Info, OrderDrawer, RefundButton, StageTag, notifyDesk, useDebounced, usePager, useUrlSearch } from './shared.jsx';
import { MoreMenu, SkeletonRows } from './deskKit.jsx';

const useRefreshEvent = (reload) => useEffect(() => { const on = () => reload(); window.addEventListener('desk-refresh', on); return () => window.removeEventListener('desk-refresh', on); }, []); // eslint-disable-line react-hooks/exhaustive-deps
const Search = ({ q, setQ }) => <input type="search" placeholder="Search order number, name or phone" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search" />;
const Stat = ({ label, value, tone, sub }) => <div className={`sd-stat ${tone || ''}`}><span>{label}</span><b>{value}</b>{sub && <small>{sub}</small>}</div>;

// ---------------------------------------------------------------- Partial paid
export function PartialPaid() {
  const { user: me } = useStaff(); const canAct = can(me, 'confirmation');
  const [q, setQ] = useState(''); const qd = useDebounced(q);
  const { data, error, loading, reload } = useApi('/desk/queue/partial', { q: qd, limit: 200 });
  useAutoRefresh(reload, 30); useRefreshEvent(reload);
  const [open, setOpen] = useState(null);
  const s = data && data.sums;
  return (
    <section>
      <div className="qbar"><span className="grow" /><Info label="About this page">Orders where the customer paid part of the amount up front. The order is cancelled in Shopify and re-created as “-C” for the balance (for example #1300 becomes #1300-C). The “-C” order confirms itself and goes straight to the packing slip step in Dispatch.</Info></div>
      <div className="sd-stats">
        <Stat label="Partial paid orders" value={s ? s.orders : '–'} tone="violet" />
        <Stat label="Received so far" value={s ? inr(s.collected) : '–'} tone="good" sub="Includes orders replaced by a -C order" />
        <Stat label="Balance still to collect" value={s ? inr(s.balance) : '–'} tone="warn" sub="Courier collects on delivery" />
      </div>
      <div className="filters"><Search q={q} setQ={setQ} /></div>
      {loading && !data && !error && <SkeletonRows n={7} />}
      <Loading error={error} loading={false}>
        {data && (data.items.length === 0 ? <Empty title="No partial payments yet">When someone taps Update status, then Partial paid, the order is listed here. Click an order to see the payment screenshot.</Empty> : (
          <div className="tablewrap"><table className="sd-table">
            <thead><tr><th>Order</th><th>Customer</th><th>Status</th><th className="num">Order total</th><th className="num">Paid</th><th className="num">Balance</th><th>Taken by</th><th className="col-when">When</th><th></th></tr></thead>
            <tbody>{data.items.map((o) => (
              <tr key={o.orderId} className={`click ${o.stage === 'cancelled' ? 'cancelled' : ''}`} onClick={() => setOpen(o.orderId)} tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && setOpen(o.orderId)}>
                <td><b>{o.orderName}</b></td>
                <td>{tidyName(o.name) || 'No name'}<div className="muted">{fmtPhone(o.phone)}</div></td>
                <td>{o.replacement ? (o.replacement.awaiting ? <><StageTag stage="pending">Create {o.replacement.expectedName || '-C order'}</StageTag><div className="muted">in Shopify, total {inr(o.replacement.expectedTotal)}</div></> : <><StageTag stage="dispatch">Replaced by {o.replacement.name}</StageTag></>) : <StageTag stage={o.stage}>{o.stage === 'cancelled' ? 'Cancelled' : o.stage === 'dispatched' ? 'Dispatched' : 'To dispatch'}</StageTag>}{o.refundDue && <div className="bad-text">refund {inr(o.partial.amount)}</div>}</td>
                <td className="num">{inr(o.total)}</td>
                <td className="num good-text">{inr(o.partial.amount)}</td>
                <td className="num">{inr(o.partial.balance)}</td>
                <td>{o.partial.byName}{o.partial.fromFu ? <div className="muted" title={/^PP\d/i.test(o.partial.fromFu) ? `Partial-pay follow-up ${o.partial.fromFu.replace(/\D/g, '')}` : undefined}>{o.partial.fromFu}</div> : null}{o.partial.notes && <div className="muted clip" title={o.partial.notes}>“{o.partial.notes}”</div>}</td>
                <td className="col-when">{fmtWhen(o.partial.at)}</td>
                <td onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}><RefundButton o={o} canAct={canAct} /></td>
              </tr>))}</tbody>
          </table></div>
        ))}
      </Loading>
      {open && <OrderDrawer orderId={open} onClose={() => setOpen(null)} />}
    </section>
  );
}

// ---------------------------------------------------------------- Cancelled orders
export function CancelledOrders() {
  const { user } = useStaff();
  const canRestore = can(user, 'confirmation'); // admins and the confirmation team: the same people who can open this tab
  const [q, setQ] = useUrlSearch(() => setReason('')); const qd = useDebounced(q);
  const [reason, setReason] = useState('');
  const { data, error, loading, reload } = useApi('/desk/queue/cancelled', { q: qd, limit: 200 });
  useAutoRefresh(reload, 30); useRefreshEvent(reload);
  const [open, setOpen] = useState(null); const [ask, setAsk] = useState(null); const [toast, show] = useToast();
  const items = data ? data.items : [];
  const reasons = useMemo(() => { const m = new Map(); items.forEach((o) => m.set(o.cancel.reason, (m.get(o.cancel.reason) || 0) + 1)); return [...m.entries()].sort((a, b) => b[1] - a[1]); }, [items]);
  const shown = reason ? items.filter((o) => o.cancel.reason === reason) : items;
  const pager = usePager(shown.length, 50, [reason, qd]);
  const page = shown.slice((pager.page - 1) * 50, pager.page * 50);
  const s = data && data.sums;
  const restore = async () => {
    try { await api.post(`/desk/orders/${ask.orderId}/action`, { action: 'restore' }); notifyDesk(); show(`${ask.orderName} is back in the confirm queue.`); setAsk(null); reload(); }
    catch (e) { show(e.message, 'err'); setAsk(null); reload(); }
  };
  return (
    <section>
      <div className="sd-stats">
        <Stat label="Cancelled orders" value={s ? s.orders : '–'} tone="bad" />
        <Stat label="Order value lost" value={s ? inr(s.value) : '–'} tone="bad" />
        <Stat label="Cancelled by the system" value={s ? s.auto : '–'} tone="warn" sub={s && s.orders ? `${Math.round((s.auto / s.orders) * 100)}% of cancellations` : ''} />
        <Stat label="Refunds due" value={s ? inr(s.refundDue) : '–'} tone={s && s.refundDue ? 'bad' : ''} sub="Partial payments on cancelled orders" />
      </div>
      <div className="filters"><Search q={q} setQ={setQ} />
        <Info label="About cancelled orders">Every cancelled order with its full amount and reason. Nothing is cancelled automatically: a person decides on each order, the same as in Settings.</Info>
        <select value={reason} onChange={(e) => setReason(e.target.value)} aria-label="Reason"><option value="">All reasons</option>{reasons.map(([r, n]) => <option key={r} value={r}>{r} ({n})</option>)}</select></div>
      {loading && !data && !error && <SkeletonRows n={7} />}
      <Loading error={error} loading={false}>
        {data && (shown.length === 0 ? <Empty title="No cancelled orders">{q || reason ? 'Nothing matches these filters.' : 'Cancelled orders and their reasons will be listed here.'}</Empty> : (
          <>
            <div className="tablewrap"><table className="sd-table">
              <thead><tr><th>Order</th><th>Customer</th><th>Items</th><th className="num">Total</th><th>Reason</th><th>Cancelled by</th><th>When</th><th>From</th>{canRestore && <th />}</tr></thead>
              <tbody>{page.map((o) => (
                <tr key={o.orderId} className="click" onClick={() => setOpen(o.orderId)} tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && setOpen(o.orderId)}>
                  <td><b>{o.orderName}</b></td><td>{tidyName(o.name)}<div className="muted">{fmtPhone(o.phone)}</div></td><td className="clip" title={o.items}>{o.items && !/^unknown$/i.test(o.items) ? o.items : '—'}</td><td className="num">{inr(o.total)}{o.refundDue && <div className="bad-text">refund {inr(o.partial.amount)}</div>}</td>
                  <td className="wrap">{o.cancel.note ? <><span className="cn-reason">{o.cancel.note}</span><div className="muted">{o.cancel.reason}</div></> : <span className="cn-reason">{o.cancel.reason}</span>}</td>
                  <td>{o.cancel.auto ? <span className="chip">{o.cancel.byName}</span> : o.cancel.byName}</td><td>{fmtWhen(o.cancel.at)}</td><td>{o.cancel.fromStage === 'pending' ? 'Pending' : o.cancel.fromStage === 'dispatch' ? 'Dispatch queue' : 'Confirm queue'}</td>
                  {canRestore && <td className="cn-more" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}><MoreMenu items={[{ key: 'restore', label: 'Restore entry in confirm queue', onClick: () => setAsk(o) }]} /></td>}
                </tr>))}</tbody>
            </table></div>
            {pager.node}
          </>
        ))}
      </Loading>
      {ask && <Sheet title={`Restore ${ask.orderName}?`} onClose={() => setAsk(null)}><p>The order goes back to the confirm queue at FU1 and the follow-up count starts again. Its history is kept.</p><button className="btn big" onClick={restore}>Restore to confirm queue</button></Sheet>}
      {open && <OrderDrawer orderId={open} onClose={() => setOpen(null)} />}
      {toast}
    </section>
  );
}
