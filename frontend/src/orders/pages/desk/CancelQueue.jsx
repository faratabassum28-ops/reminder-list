import React, { useEffect, useState } from 'react';
import { tidyName } from './deskKit.jsx';
import { useApi } from '../../api.js';
import { Loading } from '../../components.jsx';
import { useToast } from '../../deskUi.jsx';
import { fmtWhen, useAutoRefresh } from '../../flowUi.js';
import { inr, int } from '../../format.js';
import { can, useStaff } from '../../staff.jsx';
import { isAdmin as isAdminUser } from '../../flowUi.js';
import { Empty, OrderDrawer, PayTag, PhoneIcon, UpdateStatusSheet, WhoFilter, fmtPhone, peopleFor, useAssign, useBulkAssign, useClock, useDebounced, useDeskConfig, useLabels, useRefund, useTeam, useUrlSearch } from './shared.jsx';
import { AssigneeChip, Avatars, MoreMenu, itemsShort } from './deskKit.jsx';
import { QueueBar } from './deskBars.jsx';

// Cancel Queue: orders that sat in Pending for 48 hours (or got no answer on the last Pending follow-up) without the team confirming or cancelling them.
// Nothing here is cancelled by the system. Each order needs a final decision from the team, through the same Update status form as everywhere else.
const waited = (ms) => { const m = Math.max(0, Math.floor(ms / 60000)); if (m < 60) return `${m} min`; const h = Math.floor(m / 60); if (h < 48) return `${h} h`; return `${Math.floor(h / 24)} d`; };

function CqCard({ o, canAct, now, offset, onChoose, onOpen, assign, picked, onPick }) {
  const cq = o.cancelQueue || {};
  const since = cq.at ? waited(now + offset - new Date(cq.at).getTime()) : null;
  const meta = [cq.fromFu ? `From ${cq.fromFu}` : null, o.dnpCount ? `${o.dnpCount} unanswered ${o.dnpCount === 1 ? 'call' : 'calls'}` : null, cq.at ? `Since ${fmtWhen(cq.at)}` : null].filter(Boolean);
  const rf = useRefund(o, canAct);
  const it = itemsShort(o.items);
  return (
    <article className="sd-card qc cq-card" aria-label={`${o.orderName}, cancel queue`}>
      <div className="cq-main">
        <header className="qc-top">
          {onPick && <input type="checkbox" className="dq-pick" checked={!!picked} onChange={() => onPick(o.orderId)} aria-label={`Select ${o.orderName}`} />}
          <button className="link" onClick={() => onOpen(o.orderId)}>{o.orderName}</button>
          <span className="qc-amt">{inr(o.total)}</span>
          <PayTag o={o} />
          <span className="grow" />
          {since && <span className={`sd-due ${cq.at && now + offset - new Date(cq.at).getTime() > 12 * 3600e3 ? 'late' : 'wait'}`} title="Time in this queue. Red after 12 h: these are final decisions.">Waiting {since}</span>}
          {assign && <AssigneeChip o={o} {...assign} />}
        </header>
        <div className="qc-who"><b>{tidyName(o.name) || 'No name'}</b>{o.city ? <span className="muted"> · {o.city}</span> : null}{it.main ? <span className="muted"> · <span title={it.full}>{it.main}{it.extra ? <em className="qc-plus"> +{it.extra}</em> : null}</span></span> : <span className="muted"> · Items not loaded</span>}</div>
        {meta.length > 0 && <div className="qc-last">{meta.join(' · ')}</div>}
        {o.lastAction && <div className="qc-last" title={o.lastAction.label}>Last: {o.lastAction.label}</div>}
      </div>
      {canAct && (
        <div className="qc-actions cq-act">
          {o.phone ? <a className="btn sd-call" href={`tel:${o.phone}`} aria-label={`Call ${fmtPhone(o.phone)}`}><PhoneIcon /> Call<span className="qc-num">{fmtPhone(o.phone).replace(/^\+91\s/, '')}</span></a> : null}
          <button className="btn ghost sd-update" onClick={() => onChoose(o, 'confirm')}>Confirmed</button>
          <button className="btn ghost sd-update" onClick={() => onChoose(o, 'partial_paid')}>Partial paid</button>
          <button className="btn ghost dq-cancel" onClick={() => onChoose(o, 'cancel')}>Cancel</button>
          <MoreMenu items={[o.wa && { key: 'wa', label: 'WhatsApp', href: o.wa, external: true }, rf.item]} />
        </div>
      )}
      {rf.sheet}
    </article>
  );
}

export default function CancelQueue() {
  const { user } = useStaff();
  const { L } = useLabels();
  const actor = can(user, 'confirmation');
  const isAdmin = isAdminUser(user);
  const conf = useDeskConfig();
  const team = useTeam(); const people = peopleFor(team, 'confirmation');
  const [q, setQ] = useUrlSearch(() => setWho('')); const qd = useDebounced(q);
  const [who, setWho] = useState('');
  const { data, error, loading, reload } = useApi('/desk/board/cancelq', { q: qd, assignee: who });
  useAutoRefresh(reload, 20);
  useEffect(() => { const on = () => reload(); window.addEventListener('desk-refresh', on); return () => window.removeEventListener('desk-refresh', on); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const { now, offset } = useClock(data && data.now);
  const [toast, show] = useToast();
  const [open, setOpen] = useState(null); const [sheet, setSheet] = useState(null);
  const items = (data && data.columns && [...(data.columns[0] || []), ...(data.columns[1] || []), ...(data.columns[2] || []), ...(data.columns[3] || [])]) || [];
  const total = data && data.counts ? data.counts.cancelq : null;
  const mode = data && data.assign && data.assign.modes ? data.assign.modes.cancelq : 'off';
  const assign = useAssign({ reload, show });
  const bulk = useBulkAssign({ items, enabled: isAdmin && mode !== 'off', people, reload, show });
  const assignProp = mode && mode !== 'off' ? { mode, isAdmin, me: user.id, people, onAssign: assign } : null;
  const hours = conf && conf.cancelQueueHours ? conf.cancelQueueHours : 48;
  const done = () => { setSheet(null); reload(); };
  return (
    <section>
      <QueueBar
        stats={total != null ? [[int(total), 'waiting for a decision', total ? 'warn' : '']] : []}
        q={q} setQ={setQ}
        who={<WhoFilter value={who} onChange={setWho} people={isAdmin ? people : []} show={(mode && mode !== 'off') || !!who} />}
        info={<span>Orders that are still in {L('tabPending')} after {hours} hours land here. Nothing is cancelled automatically: confirm, take a partial payment or cancel each order.</span>}
      />
      {bulk.bar}
      <Loading error={error} loading={loading && !data}>
        {data && (
          items.length === 0
            ? <Empty title="Nothing to decide">{q || who ? 'No orders match this.' : `Orders arrive here ${hours} hours after they move to ${L('tabPending')} if nobody has confirmed or cancelled them.`}</Empty>
            : <div className="cq-grid cq-list">{items.map((o) => <CqCard key={o.orderId} o={o} canAct={actor} now={now} offset={offset} onChoose={(ord, start) => setSheet({ order: ord, start })} onOpen={setOpen} assign={assignProp} picked={isAdmin && assignProp ? bulk.picked.includes(o.orderId) : null} onPick={isAdmin && assignProp ? bulk.pick : null} />)}</div>
        )}
      </Loading>
      {sheet && <UpdateStatusSheet order={sheet.order} start={sheet.start} conf={conf} now={now} offset={offset} show={show} onClose={() => setSheet(null)} onDone={done} />}
      {open && <OrderDrawer orderId={open} onClose={() => setOpen(null)} />}
      {toast}
    </section>
  );
}
