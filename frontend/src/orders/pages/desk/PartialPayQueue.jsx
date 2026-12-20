import React, { useEffect, useState } from 'react';
import { tidyName } from './deskKit.jsx';
import { api, useApi } from '../../api.js';
import { Loading } from '../../components.jsx';
import { Sheet, useToast } from '../../deskUi.jsx';
import { fmtWhen, useAutoRefresh } from '../../flowUi.js';
import { inr, int } from '../../format.js';
import { can, useStaff } from '../../staff.jsx';
import { isAdmin as isAdminUser } from '../../flowUi.js';
import { Empty, Info, OrderDrawer, PayTag, PhoneIcon, UpdateStatusSheet, WhoFilter, fmtPhone, notifyDesk, peopleFor, useAssign, useBulkAssign, useClock, useDebounced, useDeskConfig, useLabels, useRefund, useTeam, useUrlSearch } from './shared.jsx';
import { AssigneeChip, Avatars, MoreMenu, itemsShort } from './deskKit.jsx';
import { QueueBar } from './deskBars.jsx';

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
      <p className="muted">{tidyName(o.name) || 'No name'} · {inr(o.total)}.{o.partialQueue && o.partialQueue.note ? ` Sent here for: “${o.partialQueue.note}”.` : ''}</p>
      <label className="sheet-label" htmlFor="pp-note">What did the customer say? (optional)</label>
      <textarea id="pp-note" className="sd-text" rows={3} maxLength={300} autoFocus value={note} onChange={(e) => setNote(e.target.value)} placeholder="For example: will pay the advance by evening" />
      {last && <div className="banner warn">This is the 3rd follow-up. Saving it confirms the order automatically and moves it to {L('tabDispatch')}.</div>}
      <button className="btn big good" disabled={busy} onClick={submit}>{busy ? 'Saving…' : last ? 'Follow-up done · confirm order' : `Follow-up done · move to follow-up ${o.fuNo + 1}`}</button>
    </Sheet>
  );
}

function PpCard({ o, canAct, onFollow, onChoose, onOpen, assign, picked, onPick }) {
  const pq = o.partialQueue || {};
  const rf = useRefund(o, canAct);
  const it = itemsShort(o.items);
  return (
    <article className="sd-card qc held" aria-label={`${o.orderName}, partial-pay queue`}>
      <header className="qc-top">
        {onPick && <input type="checkbox" className="dq-pick" checked={!!picked} onChange={() => onPick(o.orderId)} aria-label={`Select ${o.orderName}`} />}
        <button className="link" onClick={() => onOpen(o.orderId)}>{o.orderName}</button>
        <span className="qc-amt">{inr(o.total)}</span>
        <PayTag o={o} />
        <span className="grow" />
        {pq.at && (() => { const h = Math.max(0, (Date.now() - new Date(pq.at).getTime()) / 3600e3); return <span className={`sd-due ${h >= 48 ? 'late' : 'wait'}`} title={`In this queue since ${fmtWhen(pq.at)}`}>{h < 24 ? `${Math.max(1, Math.floor(h))} h` : `${Math.floor(h / 24)} ${Math.floor(h / 24) === 1 ? 'day' : 'days'}`}</span>; })()}
        {assign && <AssigneeChip o={o} {...assign} />}
      </header>
      <div className="qc-who"><b>{tidyName(o.name) || 'No name'}</b>{o.city ? <span className="muted"> · {o.city}</span> : null}{it.main ? <span className="muted"> · <span title={it.full}>{it.main}{it.extra ? <em className="qc-plus"> +{it.extra}</em> : null}</span></span> : <span className="muted"> · Items not loaded</span>}</div>
      {pq.at && <div className="dq-note"><b>Moved here</b>{pq.note ? <> “{pq.note}”</> : ''}<span className="muted"> · {pq.byName}, {fmtWhen(pq.at)}{pq.fromFu ? ` · from ${pq.fromFu}` : ''}</span></div>}
      {pq.fuAt && <div className="dq-note"><b>Last follow-up</b>{pq.fuNote ? <> “{pq.fuNote}”</> : ' done'}<span className="muted"> · {pq.fuByName}, {fmtWhen(pq.fuAt)}{pq.calls > 1 ? ` · ${pq.calls} calls` : ''}</span></div>}
      {canAct && (
        <div className="qc-actions">
          {o.phone ? <a className="btn sd-call" href={`tel:${o.phone}`} aria-label={`Call ${fmtPhone(o.phone)}`}><PhoneIcon /> Call<span className="qc-num">{fmtPhone(o.phone).replace(/^\+91\s/, '')}</span></a> : null}
          <button className="btn ghost sd-update" onClick={() => onFollow(o)}>Follow-up done</button>
          <MoreMenu items={[o.wa && { key: 'wa', label: 'WhatsApp', href: o.wa, external: true }, { key: 'confirm', label: 'Confirmed', onClick: () => onChoose(o, 'confirm') }, { key: 'partial', label: 'Partial paid', onClick: () => onChoose(o, 'partial_paid') }, rf.item, { key: 'cancel', label: 'Cancel', danger: true, onClick: () => onChoose(o, 'cancel') }]} />
        </div>
      )}
      {rf.sheet}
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
  const [openEmpty, setOpenEmpty] = useState({}); // an empty column the person chose to open
  const emptyCol = (n) => n > 1 && !q && !who && data && (data.columns[n] || []).length === 0 && !openEmpty[n];
  const done = (setter) => () => { setter(null); reload(); };
  return (
    <section>
      <QueueBar
        stats={[]}
        q={q} setQ={setQ}
        who={<WhoFilter value={who} onChange={setWho} people={isAdmin ? people : []} show={(mode && mode !== 'off') || !!who} />}
        info={<span>Orders sent here from the Confirm queue or Pending orders are followed up 3 times. After the 3rd follow-up the order is confirmed automatically and moves to the Dispatch queue.</span>}
      />
      {bulk.bar}
      <Loading error={error} loading={loading && !data}>
        {data && (
          <div className="dq-board" style={{ gridTemplateColumns: COLS.map((n) => (emptyCol(n) ? '44px' : 'minmax(0, 1fr)')).join(' ') }}>
            {COLS.map((n) => {
              const items = data.columns[n] || [];
              if (emptyCol(n)) return <button key={n} type="button" className="dq-col dq-strip" onClick={() => setOpenEmpty((m) => ({ ...m, [n]: true }))} title={`Follow-up ${n} is empty. Open it.`} aria-label={`Follow-up ${n}, empty. Open it.`}><span>Follow-up {n} · 0</span></button>;
              return (
                <div key={n} className="dq-col pend">
                  <div className="dq-colhead ch">
                    <h2>Follow-up {n}</h2><span className="sd-count">{items.length}</span>
                    <Info label={`About follow-up ${n}`}>{n < 3 ? 'Call the customer, then press Follow-up done.' : 'Follow-up done here confirms the order automatically.'}</Info>
                    {assignProp && <Avatars items={items} />}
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
