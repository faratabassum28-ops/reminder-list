import React, { useEffect, useState } from 'react';
import { tidyName } from './deskKit.jsx';
import { api, useApi } from '../../api.js';
import { Loading } from '../../components.jsx';
import { Sheet, useToast } from '../../deskUi.jsx';
import { duration, fmtWhen, useAutoRefresh } from '../../flowUi.js';
import { inr } from '../../format.js';
import { can, useStaff } from '../../staff.jsx';
import { isAdmin as isAdminUser } from '../../flowUi.js';
import { PROVIDERS, ProviderBadge, providerLabel, providerStyle } from '../../providers.jsx';
import { Empty, Info, OrderDrawer, PayTag, PhoneIcon, WhoFilter, fmtPhone, notifyDesk, peopleFor, useAssign, useBulkAssign, useClock, useDebounced, useLabels, useRefund, useTeam, useUrlSearch } from './shared.jsx';
import { AssigneeChip, Avatars, MoreMenu, itemsShort } from './deskKit.jsx';
import { QueueBar } from './deskBars.jsx';
import { CancelSheet, ResumeSheet, STEP_KEYS } from './DispatchBoard.jsx';

// Orders the packing team put on hold, chased in two follow-up calls: FU1, then FU2.
// Each column lists its cards one under another. Calling the customer at FU1 moves the order to FU2.

function CallSheet({ order: o, show, onClose, onDone }) {
  const [note, setNote] = useState(''); const [busy, setBusy] = useState(false);
  const fu = o.dq.hold.fu === 2 ? 2 : 1;
  const submit = async () => {
    setBusy(true);
    try { await api.post(`/desk/dispatch/${o.orderId}/hold-followup`, { note: note.trim() }); notifyDesk(); show(fu === 1 ? `${o.orderName} moved to FU2.` : `Call saved for ${o.orderName}.`); onDone(); }
    catch (e) { show(e.message, 'err'); if (e.status === 409) onDone(); } finally { setBusy(false); }
  };
  return (
    <Sheet title={`FU${fu} call · ${o.orderName}`} onClose={onClose}>
      <p className="muted">{tidyName(o.name) || 'No name'} · {inr(o.total)}. Held for: “{o.dq.hold.note}”.</p>
      <label className="sheet-label" htmlFor="fu-note">What did the customer say? (optional)</label>
      <textarea id="fu-note" className="sd-text" rows={3} maxLength={300} autoFocus value={note} onChange={(e) => setNote(e.target.value)} placeholder="For example: will confirm the new address by evening" />
      <button className="btn big good" disabled={busy} onClick={submit}>{busy ? 'Saving…' : fu === 1 ? 'Call done · move to FU2' : 'Call done'}</button>
    </Sheet>
  );
}

function HoldCard({ o, now, offset, canAct, onCall, onResume, onCancel, onOpen, assign, picked, onPick }) {
  const { L } = useLabels();
  const h = o.dq.hold;
  const ms = now + offset - new Date(h.at).getTime();
  const phone = o.phone || o.mobile || '';
  const rf = useRefund(o, canAct);
  const it = itemsShort(o.items);
  const days = ms / 86400000;
  const age = days >= 7 ? 'red' : days >= 3 ? 'amber' : ''; // old holds turn into lost revenue unnoticed: amber after 3 days, red after 7
  return (
    <article className="sd-card qc held" aria-label={`${o.orderName}, on hold`}>
      <header className="qc-top">
        {onPick && <input type="checkbox" className="dq-pick" checked={!!picked} onChange={() => onPick(o.orderId)} aria-label={`Select ${o.orderName}`} />}
        <button className="link" onClick={() => onOpen(o.orderId)}>{o.orderName}</button>
        <span className="qc-amt">{inr(o.total)}</span>
        <PayTag o={o} />{o.partial && <span className="sd-pay part">{L('payPartial')}</span>}<ProviderBadge provider={o.dq.provider} />
        <span className="grow" />
        <span className={`sd-due wait age ${age}`} title={`On hold since ${fmtWhen(h.at)}`}>{duration(Math.max(0, ms))}</span>
        {assign && <AssigneeChip o={o} {...assign} />}
      </header>
      <div className="qc-who"><b>{tidyName(o.name) || 'No name'}</b>{o.city ? <span className="muted"> · {o.city}</span> : null}{it.main ? <span className="muted"> · <span title={it.full}>{it.main}{it.extra ? <em className="qc-plus"> +{it.extra}</em> : null}</span></span> : <span className="muted"> · Items not loaded</span>}</div>
      <div className="dq-note"><b>Note</b> “{h.note}”<span className="muted"> · {h.byName}, {fmtWhen(h.at)} · was at {L(STEP_KEYS[h.step] || 'stepSlip')}</span></div>
      {h.fuAt && <div className="dq-note"><b>Last call</b>{h.fuNote ? <> “{h.fuNote}”</> : ' done'}<span className="muted"> · {h.fuByName}, {fmtWhen(h.fuAt)}{h.calls > 1 ? ` · ${h.calls} calls` : ''}</span></div>}
      {canAct && (
        <div className="qc-actions">
          {phone ? <a className="btn sd-call" href={`tel:${phone}`} aria-label={`Call ${fmtPhone(phone)}`}><PhoneIcon /> Call<span className="qc-num">{fmtPhone(phone).replace(/^\+91\s/, '')}</span></a> : null}
          <button className="btn ghost sd-update" onClick={() => onCall(o)}>{h.fu === 2 ? 'Log call' : 'Call done'}</button>
          <button className="btn ghost sd-update" onClick={() => onResume(o)}>▶ Resume</button>
          <MoreMenu items={[o.wa && { key: 'wa', label: 'WhatsApp', href: o.wa, external: true }, rf.item, { key: 'cancel', label: 'Cancel order', danger: true, onClick: () => onCancel(o) }]} />
        </div>
      )}
      {rf.sheet}
    </article>
  );
}

export default function HoldOrders() {
  const { user } = useStaff();
  const { fu } = useLabels();
  const actor = can(user, 'packing');
  const isAdmin = isAdminUser(user);
  const team = useTeam(); const people = peopleFor(team, 'dispatch');
  const [who, setWho] = useState('');
  const [q, setQ] = useUrlSearch(() => { setView(''); setWho(''); }); const qd = useDebounced(q);
  const { data, error, loading, reload } = useApi('/desk/dispatch/board', { q: qd, assignee: who });
  useAutoRefresh(reload, 20);
  useEffect(() => { const on = () => reload(); window.addEventListener('desk-refresh', on); return () => window.removeEventListener('desk-refresh', on); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const { now, offset } = useClock(data && data.now);
  const [toast, show] = useToast();
  const [open, setOpen] = useState(null);
  const [calling, setCalling] = useState(null); const [resuming, setResuming] = useState(null); const [cancelling, setCancelling] = useState(null);
  const [view, setView] = useState(''); // '' = every service | a service key | 'none' = held before a service was chosen
  const heldAll = ((data && data.hold) || []).filter((o) => o.dq && o.dq.hold);
  useEffect(() => { if (data) window.dispatchEvent(new CustomEvent('desk-hold-count', { detail: heldAll.length })); }, [data]); // eslint-disable-line react-hooks/exhaustive-deps
  const svcOf = (o) => o.dq.provider || 'none';
  const byService = Object.fromEntries([...PROVIDERS, 'none'].map((k) => [k, heldAll.filter((o) => svcOf(o) === k).length]));
  const held = view ? heldAll.filter((o) => svcOf(o) === view) : heldAll;
  const cols = [['FU1', held.filter((o) => o.dq.hold.fu !== 2)], ['FU2', held.filter((o) => o.dq.hold.fu === 2)]];
  const tabs = [['', 'All', heldAll.length], ...PROVIDERS.map((p) => [p, providerLabel(p), byService[p]]), ...(byService.none ? [['none', 'No service yet', byService.none]] : [])];
  const done = (setter) => () => { setter(null); reload(); };
  const [openEmpty, setOpenEmpty] = useState(false); // an empty FU2 the person chose to open
  const emptyCol = (i) => i === 1 && !q && !who && !view && cols[1][1].length === 0 && !openEmpty;
  const mode = data && data.assign && data.assign.modes ? data.assign.modes.hold : 'off';
  const assign = useAssign({ reload, show });
  const bulk = useBulkAssign({ items: held, enabled: isAdmin && mode !== 'off', people, reload, show });
  const assignProp = mode && mode !== 'off' ? { mode, isAdmin, me: user.id, people, onAssign: assign } : null;

  return (
    <section>
      <QueueBar
        stats={data ? [[heldAll.length, 'on hold'], [cols[0][1].length, `in ${fu('FU1')}`], [cols[1][1].length, `in ${fu('FU2')}`], ...(view ? [[held.length, 'shown']] : [])] : []}
        q={q} setQ={setQ}
        who={<WhoFilter value={who} onChange={setWho} people={isAdmin ? people : []} show={(mode && mode !== 'off') || !!who} />}
        info={<span>Held orders have no packing deadline. Call the customer, then press Call done: the order moves from {fu('FU1')} to {fu('FU2')}. Resume sends it back to its dispatch step.</span>}
      />
      {data && <div className="prov-filter" role="group" aria-label="Show which service">
        {tabs.map(([key, label, n]) => <button key={key || 'all'} className={view === key ? 'on' : ''} style={key && key !== 'none' ? providerStyle(key) : undefined} aria-pressed={view === key} onClick={() => setView(key)}>{label}<b>{n}</b></button>)}
      </div>}
      {bulk.bar}
      <Loading error={error} loading={loading && !data}>
        {data && (
          <div className="dq-board two" style={{ gridTemplateColumns: cols.map((_, i) => (emptyCol(i) ? '44px' : 'minmax(0, 1fr)')).join(' ') }}>
            {cols.map(([canon, items], i) => (emptyCol(i) ? (
              <button key={canon} type="button" className="dq-col dq-strip" onClick={() => setOpenEmpty(true)} title={`${fu(canon)} is empty. Open it.`} aria-label={`${fu(canon)}, empty. Open it.`}><span>{fu(canon)} · 0</span></button>
            ) : (
              <div key={canon} className={`dq-col fu${i + 1}`}>
                <div className="dq-colhead ch"><h2>{fu(canon)}</h2><span className="sd-count">{items.length}</span>
                  <Info label={`About ${fu(canon)}`}>{i === 0 ? 'Newly held. Call the customer first.' : 'Already called once. Follow up again.'}</Info>{assignProp && <Avatars items={items} />}</div>
                <div className="dq-cards">
                  {items.length === 0 ? <Empty title="Nothing here">{q || who ? 'No orders match this.' : i === 0 ? 'Orders put on hold from Dispatch appear here.' : 'Orders arrive here after the first call.'}</Empty>
                    : items.map((o) => <HoldCard key={o.orderId} o={o} now={now} offset={offset} canAct={actor} onCall={setCalling} onResume={setResuming} onCancel={setCancelling} onOpen={setOpen} assign={assignProp} picked={isAdmin && assignProp ? bulk.picked.includes(o.orderId) : null} onPick={isAdmin && assignProp ? bulk.pick : null} />)}
                </div>
              </div>
            )))}
          </div>
        )}
      </Loading>
      {calling && <CallSheet order={calling} show={show} onClose={() => setCalling(null)} onDone={done(setCalling)} />}
      {resuming && <ResumeSheet order={resuming} show={show} onClose={() => setResuming(null)} onDone={done(setResuming)} />}
      {cancelling && <CancelSheet order={cancelling} reasons={(data && data.cancelReasons) || []} show={show} onClose={() => setCancelling(null)} onDone={done(setCancelling)} />}
      {open && <OrderDrawer orderId={open} onClose={() => setOpen(null)} />}
      {toast}
    </section>
  );
}
