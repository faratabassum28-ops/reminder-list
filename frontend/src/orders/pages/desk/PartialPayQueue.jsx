import React, { useEffect, useState } from 'react';
import { api, useApi } from '../../api.js';
import { Loading } from '../../components.jsx';
import { Sheet, useToast } from '../../deskUi.jsx';
import { fmtWhen, useAutoRefresh } from '../../flowUi.js';
import { inr, int } from '../../format.js';
import { can, useStaff } from '../../staff.jsx';
import { isAdmin as isAdminUser } from '../../flowUi.js';
import { AssigneeRow, Empty, OrderDrawer, PayTag, RefundButton, UpdateStatusSheet, WhoFilter, Workload, notifyDesk, peopleFor, useAssign, useBulkAssign, useClock, useDebounced, useDeskConfig, useLabels, useTeam, useUrlSearch } from './shared.jsx';

// Partial-Pay queue: worked like the On hold queue. Three follow-up columns (FU1, FU2, FU3). "Follow-up done" logs a call and moves the order to the
// next column; logging the third one confirms the order automatically and sends it to the Dispatch queue. A person can still confirm, take a
// partial payment or cancel at any time.
const COLS = [1, 2, 3];

function FollowUpSheet({ order: o, show, onClose, onDone }) {
  const { L } = useLabels();
  const [note, setNote] = useState(''); const [busy, setBusy] = useState(false);
  const last = o.fuNo >= 3;
  const submit = async () => {
    setBusy(true);
    try {
      const r = await api.post(`/desk/orders/${o.orderId}/action`, { action: 'ppq_followup', note: note.trim() });
      notifyDesk();
      show(r.stage === 'dispatch' ? `${o.orderName}: 3 follow-ups done. Confirmed automatically, now in ${L('tabDispatch')}.` : `${o.orderName} moved to follow-up ${r.fuNo}.`);
      onDone();
    } catch (e) { show(e.message, 'err'); if (e.status === 409) onDone(); } finally { setBusy(false); }
  };
  return (
    <Sheet title={`Follow-up ${o.fuNo} of 3 · ${o.orderName}`} onClose={onClose}>
      <p className="muted">{o.name || 'No name'} · {inr(o.total)}.{o.partialQueue && o.partialQueue.note ? ` Sent here for: “${o.partialQueue.note}”.` : ''}</p>
      <label className="sheet-label" htmlFor="pp-note">What did the customer say? (optional)</label>
      <textarea id="pp-note" className="sd-text" rows={3} maxLength={300} autoFocus value={note} onChange={(e) => setNote(e.target.value)} placeholder="For example: will pay the advance by evening" />
      {last && <div className="banner warn">This is the 3rd follow-up. Saving it confirms the order automatically and moves it to {L('tabDispatch')}.</div>}
      <button className="btn big good" disabled={busy} onClick={submit}>{busy ? 'Saving…' : last ? 'Follow-up done · confirm order' : `Follow-up done · move to follow-up ${o.fuNo + 1}`}</button>
    </Sheet>
  );
}

function PpCard({ o, canAct, onFollow, onChoose, onOpen, assign, picked, onPick }) {
  const pq = o.partialQueue || {};
  return (
    <article className="sd-card dispatch dq-card held" aria-label={`${o.orderName}, partial-pay queue`}>
      <header>
        <div className="sd-id">{onPick && <input type="checkbox" className="dq-pick" checked={!!picked} onChange={() => onPick(o.orderId)} aria-label={`Select ${o.orderName}`} />}<button className="link" onClick={() => onOpen(o.orderId)}>{o.orderName}</button><PayTag o={o} /></div>
        <span className="sd-due wait" title={pq.at ? `In this queue since ${fmtWhen(pq.at)}` : ''}>FU{o.fuNo}/3</span>
      </header>
      <div className="sd-who"><b>{o.name || 'No name'}</b>{o.city ? <span className="muted"> · {o.city}</span> : null}</div>
      <div className="sd-line"><span className="sd-amt">{inr(o.total)}</span><span className="sd-items" title={o.items}>{o.items || 'Items not loaded'}</span></div>
      {pq.at && <div className="dq-note"><b>Sent here</b>{pq.note ? <> “{pq.note}”</> : ''}<span className="muted"> · {pq.byName}, {fmtWhen(pq.at)}{pq.fromFu ? ` · from ${pq.fromFu}` : ''}</span></div>}
      {pq.fuAt && <div className="dq-note"><b>Last follow-up</b>{pq.fuNote ? <> “{pq.fuNote}”</> : ' done'}<span className="muted"> · {pq.fuByName}, {fmtWhen(pq.fuAt)}{pq.calls > 1 ? ` · ${pq.calls} calls` : ''}</span></div>}
      {assign && <AssigneeRow o={o} {...assign} />}
      {canAct && (
        <>
          <div className="dq-row dq-actions">
            <button className="btn good dq-resume" onClick={() => onFollow(o)}>{o.phone ? '☎ ' : ''}Follow-up done</button>
            {o.wa && <a className="btn ghost" href={o.wa} target="_blank" rel="noopener noreferrer">WhatsApp</a>}
          </div>
          <div className="dq-row dq-actions">
            <button className="btn ghost" onClick={() => onChoose(o, 'confirm')}>Confirmed</button>
            <button className="btn ghost" onClick={() => onChoose(o, 'partial_paid')}>Partial paid</button>
            <button className="btn ghost dq-cancel" onClick={() => onChoose(o, 'cancel')}>Cancel</button>
            <RefundButton o={o} canAct={canAct} />
          </div>
        </>
      )}
    </article>
  );
}

export default function PartialPayQueue() {
  const { user } = useStaff();
  const actor = can(user, 'confirmation');
  const isAdmin = isAdminUser(user);
  const conf = useDeskConfig();
  const team = useTeam(); const people = peopleFor(team, 'confirmation');
  const [q, setQ] = useUrlSearch(() => setWho('')); const qd = useDebounced(q);
  const [who, setWho] = useState('');
  const { data, error, loading, reload } = useApi('/desk/board/partialq', { q: qd, assignee: who });
  useAutoRefresh(reload, 20);
  useEffect(() => { const on = () => reload(); window.addEventListener('desk-refresh', on); return () => window.removeEventListener('desk-refresh', on); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const { now, offset } = useClock(data && data.now);
  const [toast, show] = useToast();
  const [open, setOpen] = useState(null); const [follow, setFollow] = useState(null); const [sheet, setSheet] = useState(null);
  const counts = data && data.counts && data.counts.partialq;
  const all = data && data.columns ? COLS.flatMap((n) => data.columns[n] || []) : [];
  const mode = data && data.assign && data.assign.modes ? data.assign.modes.partialq : 'off';
  const assign = useAssign({ reload, show });
  const bulk = useBulkAssign({ items: all, enabled: isAdmin && mode !== 'off', people, reload, show });
  const assignProp = mode && mode !== 'off' ? { mode, isAdmin, me: user.id, people, onAssign: assign } : null;
  const done = (setter) => () => { setter(null); reload(); };
  return (
    <section>
      <div className="dq-head">
        <p className="sd-hint">Orders sent here from the Confirm queue or Pending orders are followed up 3 times. After the 3rd follow-up the order is confirmed automatically and moves to the Dispatch queue.</p>
      </div>
      {counts && (
        <div className="sd-stats cq-stats" aria-label="Queue counts">
          <div className="sd-stat"><span>In Partial-pay queue</span><b>{int(counts.total)}</b></div>
          {COLS.map((n) => <div key={n} className="sd-stat"><span>Follow-up {n}</span><b>{int(counts.fu[n - 1])}</b></div>)}
        </div>
      )}
      <div className="filters">
        <input type="search" placeholder="Search order number, name or phone" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search" />
        <WhoFilter value={who} onChange={setWho} people={isAdmin ? people : []} show={(mode && mode !== 'off') || !!who} />
        <span className="grow" />
        {data && <span className="muted">{data.shown} {data.shown === 1 ? 'order' : 'orders'}</span>}
      </div>
      {mode !== 'off' && isAdmin && <Workload items={all} />}
      {bulk.bar}
      <Loading error={error} loading={loading && !data}>
        {data && (
          <div className="dq-board">
            {COLS.map((n) => {
              const items = data.columns[n] || [];
              return (
                <div key={n} className="dq-col pend">
                  <div className="dq-colhead">
                    <div className="dq-title"><h2>Follow-up {n}</h2><span className="sd-count">{items.length}</span></div>
                    <small>{n < 3 ? 'Call the customer, then press Follow-up done.' : 'Follow-up done here confirms the order automatically.'}</small>
                  </div>
                  <div className="dq-cards">
                    {items.length === 0
                      ? <Empty title="Nothing here">{q || who ? 'No orders match this.' : n === 1 ? 'Use “Send to Partial Pay Queue” on a Confirm queue card.' : 'Cards arrive here after a follow-up in the column before.'}</Empty>
                      : items.map((o) => <PpCard key={o.orderId} o={o} canAct={actor} onFollow={setFollow} onChoose={(ord, start) => setSheet({ order: ord, start })} onOpen={setOpen} assign={assignProp} picked={isAdmin && assignProp ? bulk.picked.includes(o.orderId) : null} onPick={isAdmin && assignProp ? bulk.pick : null} />)}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Loading>
      {follow && <FollowUpSheet order={follow} show={show} onClose={() => setFollow(null)} onDone={done(setFollow)} />}
      {sheet && <UpdateStatusSheet order={sheet.order} start={sheet.start} conf={conf} now={now} offset={offset} show={show} onClose={() => setSheet(null)} onDone={done(setSheet)} />}
      {open && <OrderDrawer orderId={open} onClose={() => setOpen(null)} />}
      {toast}
    </section>
  );
}
