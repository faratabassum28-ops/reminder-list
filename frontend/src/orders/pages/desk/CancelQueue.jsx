import React, { useEffect, useState } from 'react';
import { useApi } from '../../api.js';
import { Loading } from '../../components.jsx';
import { useToast } from '../../deskUi.jsx';
import { fmtWhen, useAutoRefresh } from '../../flowUi.js';
import { inr, int } from '../../format.js';
import { can, useStaff } from '../../staff.jsx';
import { Empty, OrderDrawer, PayTag, UpdateStatusSheet, useClock, useDebounced, useDeskConfig, useLabels } from './shared.jsx';

// Cancel Queue: orders that sat in Pending for 48 hours (or got no answer on the last Pending follow-up) without the team confirming or cancelling them.
// Nothing here is cancelled by the system. Each order needs a final decision from the team, through the same Update status form as everywhere else.
function CqCard({ o, canAct, onChoose, onOpen }) {
  const cq = o.cancelQueue || {};
  return (
    <article className="sd-card dispatch dq-card held" aria-label={`${o.orderName}, cancel queue`}>
      <header>
        <div className="sd-id"><button className="link" onClick={() => onOpen(o.orderId)}>{o.orderName}</button><PayTag o={o} /></div>
        <span className="sd-due now" title={cq.at ? `In this queue since ${fmtWhen(cq.at)}` : ''}>Needs decision</span>
      </header>
      <div className="sd-who"><b>{o.name || 'No name'}</b>{o.city ? <span className="muted"> · {o.city}</span> : null}</div>
      <div className="sd-line"><span className="sd-amt">{inr(o.total)}</span><span className="sd-items" title={o.items}>{o.items || 'Items not loaded'}</span></div>
      {cq.at && <div className="dq-note"><b>Waiting since</b><span className="muted"> {fmtWhen(cq.at)}{cq.fromFu ? ` · from ${cq.fromFu}` : ''}{o.dnpCount ? ` · ${o.dnpCount} unanswered ${o.dnpCount === 1 ? 'call' : 'calls'}` : ''}</span></div>}
      {o.lastAction && <div className="dq-note"><b>Last action</b><span className="muted"> {o.lastAction.label}</span></div>}
      {canAct && (
        <>
          {o.wa && <div className="dq-row dq-actions"><a className="btn ghost" href={o.wa} target="_blank" rel="noopener noreferrer">WhatsApp</a>{o.phone && <a className="btn ghost" href={`tel:${o.phone}`}>☎ Call</a>}</div>}
          <div className="dq-row dq-actions">
            <button className="btn good" onClick={() => onChoose(o, 'confirm')}>Confirmed</button>
            <button className="btn ghost" onClick={() => onChoose(o, 'partial_paid')}>Partial paid</button>
            <button className="btn ghost dq-cancel" onClick={() => onChoose(o, 'cancel')}>Cancel</button>
          </div>
        </>
      )}
    </article>
  );
}

export default function CancelQueue() {
  const { user } = useStaff();
  const { L } = useLabels();
  const actor = can(user, 'confirmation');
  const conf = useDeskConfig();
  const [q, setQ] = useState(''); const qd = useDebounced(q);
  const { data, error, loading, reload } = useApi('/desk/board/cancelq', { q: qd });
  useAutoRefresh(reload, 20);
  useEffect(() => { const on = () => reload(); window.addEventListener('desk-refresh', on); return () => window.removeEventListener('desk-refresh', on); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const { now, offset } = useClock(data && data.now);
  const [toast, show] = useToast();
  const [open, setOpen] = useState(null); const [sheet, setSheet] = useState(null);
  const items = (data && data.columns && [...(data.columns[0] || []), ...(data.columns[1] || []), ...(data.columns[2] || []), ...(data.columns[3] || [])]) || [];
  const total = data && data.counts ? data.counts.cancelq : null;
  const hours = conf && conf.cancelQueueHours ? conf.cancelQueueHours : 48;
  const done = () => { setSheet(null); reload(); };
  return (
    <section>
      <div className="dq-head">
        <p className="sd-hint">Orders that are still in {L('tabPending')} after {hours} hours land here. Nothing is cancelled automatically: confirm, take a partial payment or cancel each order.</p>
      </div>
      {total != null && (
        <div className="sd-stats cq-stats" aria-label="Queue counts">
          <div className="sd-stat warn"><span>Waiting for a decision</span><b>{int(total)}</b></div>
        </div>
      )}
      <div className="filters">
        <input type="search" placeholder="Search order number, name or phone" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search" />
        <span className="grow" />
        {data && <span className="muted">{data.shown} {data.shown === 1 ? 'order' : 'orders'}</span>}
      </div>
      <Loading error={error} loading={loading && !data}>
        {data && (
          items.length === 0
            ? <Empty title="Nothing to decide">{q ? 'No orders match this.' : `Orders arrive here ${hours} hours after they move to ${L('tabPending')} if nobody has confirmed or cancelled them.`}</Empty>
            : <div className="dq-cards">{items.map((o) => <CqCard key={o.orderId} o={o} canAct={actor} onChoose={(ord, start) => setSheet({ order: ord, start })} onOpen={setOpen} />)}</div>
        )}
      </Loading>
      {sheet && <UpdateStatusSheet order={sheet.order} start={sheet.start} conf={conf} now={now} offset={offset} show={show} onClose={() => setSheet(null)} onDone={done} />}
      {open && <OrderDrawer orderId={open} onClose={() => setOpen(null)} />}
      {toast}
    </section>
  );
}
