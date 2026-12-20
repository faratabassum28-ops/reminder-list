import React, { useEffect, useState } from 'react';
import { tidyName } from './deskKit.jsx';
import { api, useApi } from '../../api.js';
import { Loading } from '../../components.jsx';
import { Sheet, useToast } from '../../deskUi.jsx';
import { fmtWhen, useAutoRefresh } from '../../flowUi.js';
import { inr, int } from '../../format.js';
import { can, useStaff } from '../../staff.jsx';
import { isAdmin as isAdminUser } from '../../flowUi.js';
import { Empty, Info, OrderDrawer, PayTag, WhoFilter, notifyDesk, peopleFor, useAssign, useBulkAssign, useDebounced, useTeam, useUrlSearch } from './shared.jsx';
import { AssigneeChip, Avatars, MoreMenu, itemsShort } from './deskKit.jsx';
import { QueueBar } from './deskBars.jsx';

// Refund queue: prepaid and partial-paid orders the team has to refund. Two steps, always in this order:
//   1. Process refund: a person refunds the money (Shopify / Razorpay) and records it here. The website then cancels the order in Shiprocket,
//      Shipway and Shopify and adds the Shopify tag "team-refund". The money itself is never moved by this app.
//   2. Inform the customer: a person tells the customer. The order then closes as Cancelled (reason "Refunded").
const SYSTEMS = [['shiprocket', 'Shiprocket'], ['shipway', 'Shipway'], ['shopify', 'Shopify']];
const okState = (s) => ['cancelled', 'already', 'not_found', 'skipped', 'done'].includes(s); // "not in that system" is fine: nothing to cancel there
const stateText = (s) => ({ cancelled: 'cancelled', already: 'already cancelled', not_found: 'order not there', skipped: 'skipped', off: 'switched off', blocked: 'NOT cancelled: parcel already moving', failed: 'NOT cancelled' }[s] || s);

// What to tell the team after step 1: everything that still needs a hand-cancel, in plain words.
function problems(res) {
  if (!res) return [];
  const out = SYSTEMS.filter(([k]) => res[k] && !okState(res[k].state)).map(([k, name]) => `${name}: ${stateText(res[k].state)}${res[k].message ? ` (${res[k].message})` : ''}`);
  if (res.tag && res.tag.state === 'failed') out.push('Shopify tag team-refund was not added');
  return out;
}

function ProcessSheet({ o, show, onClose, onDone }) {
  const rf = o.refund || {};
  const [amount, setAmount] = useState(rf.amount != null ? String(rf.amount) : ''); const [ref, setRef] = useState(''); const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const submit = async () => {
    setBusy(true);
    try { const r = await api.post(`/desk/orders/${o.orderId}/action`, { action: 'refund_process', amount: Number(amount), ref: ref.trim() }); notifyDesk(); setResult(r.refundResult || {}); }
    catch (e) { show(e.message, 'err'); if (e.status === 409) onDone(); } finally { setBusy(false); }
  };
  if (result) {
    const bad = problems(result);
    return (
      <Sheet title={`Refund processed · ${o.orderName}`} onClose={onDone}>
        {bad.length === 0
          ? <div className="banner">Done. {o.orderName} is cancelled in Shiprocket, Shipway and Shopify and tagged team-refund. Next: Step 2, inform the customer.</div>
          : <div className="banner warn"><b>Refund saved, but cancel these by hand:</b><ul>{bad.map((b) => <li key={b}>{b}</li>)}</ul>Then carry on with Step 2.</div>}
        <button className="btn big good" onClick={onDone}>Close</button>
      </Sheet>
    );
  }
  return (
    <Sheet title={`Process refund · ${o.orderName}`} onClose={onClose}>
      <p className="muted">{tidyName(o.name) || 'No name'} · {inr(o.total)} · {rf.kind === 'prepaid' ? 'Prepaid' : 'Partial paid'}{rf.note ? ` · “${rf.note}”` : ''}</p>
      <div className="banner warn">Refund the money first (Shopify / Razorpay). Only then press the button: the order is cancelled in Shiprocket, Shipway and Shopify straight away, and cannot be restored.</div>
      <label className="sheet-label" htmlFor="rf-amt">Amount refunded (₹)</label>
      <input id="rf-amt" type="number" inputMode="decimal" min="1" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} autoFocus />
      <label className="sheet-label" htmlFor="rf-ref">Refund reference / UTR (optional)</label>
      <input id="rf-ref" type="text" maxLength={120} value={ref} onChange={(e) => setRef(e.target.value)} placeholder="Refund ID from Shopify or Razorpay" />
      <button className="btn big good" disabled={busy || !(Number(amount) > 0)} onClick={submit}>{busy ? 'Cancelling everywhere…' : 'Refund done · cancel the order'}</button>
    </Sheet>
  );
}

function InformSheet({ o, show, onClose, onDone }) {
  const rf = o.refund || {};
  const [via, setVia] = useState('whatsapp'); const [note, setNote] = useState(''); const [busy, setBusy] = useState(false);
  const digits = String(o.phone || '').replace(/\D/g, '');
  const msg = `Hello ${String(o.name || '').split(' ')[0] || ''}, this is MySoulSchool. Your refund of ₹${rf.amount != null ? rf.amount : ''} for order ${o.orderName} has been processed. It reaches your account in 5-7 working days. Please write to us if you have any questions.`.replace(/\s+,/, ',');
  const submit = async () => {
    setBusy(true);
    try { await api.post(`/desk/orders/${o.orderId}/action`, { action: 'refund_inform', via, note: note.trim() }); notifyDesk(); show(`${o.orderName}: customer informed. Order closed as Cancelled (Refunded).`); onDone(); }
    catch (e) { show(e.message, 'err'); if (e.status === 409) onDone(); } finally { setBusy(false); }
  };
  return (
    <Sheet title={`Inform the customer · ${o.orderName}`} onClose={onClose}>
      <p className="muted">{tidyName(o.name) || 'No name'} · refunded {inr(rf.amount)}{rf.ref ? ` · ref ${rf.ref}` : ''}</p>
      <div className="dq-row dq-actions">
        {digits && <a className="btn ghost" href={`https://wa.me/${digits}?text=${encodeURIComponent(msg)}`} target="_blank" rel="noopener noreferrer">WhatsApp with the message</a>}
        {o.phone && <a className="btn ghost" href={`tel:${o.phone}`}>☎ Call</a>}
      </div>
      <p className="sd-q" id="rf-via">How did you inform the customer?</p>
      <div className="sd-yn" role="radiogroup" aria-labelledby="rf-via">
        {[['whatsapp', 'WhatsApp'], ['call', 'Call'], ['email', 'Email']].map(([k, label]) => <button key={k} role="radio" aria-checked={via === k} className={via === k ? 'on yes' : ''} onClick={() => setVia(k)}>{label}</button>)}
      </div>
      <label className="sheet-label" htmlFor="rf-inote">Note (optional)</label>
      <textarea id="rf-inote" className="sd-text" rows={2} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Anything the customer said" />
      <button className="btn big good" disabled={busy} onClick={submit}>{busy ? 'Saving…' : 'Customer informed · close order'}</button>
    </Sheet>
  );
}

function RfCard({ o, step, canAct, onAct, onOpen, assign, picked, onPick }) {
  const rf = o.refund || {};
  const res = rf.cancelResult; const bad = step === 2 ? problems(res) : [];
  const it = itemsShort(o.items);
  return (
    <article className="sd-card qc held rf-card" aria-label={`${o.orderName}, refund queue`}>
      <header className="qc-top">
        {onPick && <input type="checkbox" className="dq-pick" checked={!!picked} onChange={() => onPick(o.orderId)} aria-label={`Select ${o.orderName}`} />}
        <button className="link" onClick={() => onOpen(o.orderId)}>{o.orderName}</button>
        <span className="qc-amt">{inr(o.total)}</span>
        <PayTag o={o} />
        <span className="grow" />
        {(() => { const at = step === 2 && rf.processedAt ? rf.processedAt : rf.at; if (!at) return <span className="sd-due wait">{rf.kind === 'prepaid' ? 'Prepaid' : 'Partial paid'}</span>; const h = Math.max(0, (Date.now() - new Date(at).getTime()) / 3600e3); const d = Math.floor(h / 24); return <span className={`sd-due ${d >= 2 ? 'late' : 'wait'}`} title={`In this step since ${fmtWhen(at)}`}>Waiting {h < 24 ? `${Math.max(1, Math.floor(h))} h` : `${d} ${d === 1 ? 'day' : 'days'}`}</span>; })()}
        {assign && <AssigneeChip o={o} {...assign} />}
      </header>
      <div className="qc-who"><b>{tidyName(o.name) || 'No name'}</b>{o.city ? <span className="muted"> · {o.city}</span> : null}{it.main ? <span className="muted"> · <span title={it.full}>{it.main}{it.extra ? <em className="qc-plus"> +{it.extra}</em> : null}</span></span> : <span className="muted"> · Items not loaded</span>}</div>
      <div className="rf-amount"><span>{step === 1 ? 'To refund' : 'Refunded'}</span><b>{inr(rf.amount)}</b>{step === 2 && rf.ref ? <small>ref {rf.ref}</small> : null}</div>
      <div className="dq-note"><b>Why</b> “{rf.note}”<span className="muted"> · {rf.byName}, {fmtWhen(rf.at)}{rf.fromStage ? ` · from ${rf.fromStage}` : ''}</span></div>
      {step === 2 && rf.processedAt && <div className="dq-note"><b>Refund done</b><span className="muted"> · {rf.processedBy}, {fmtWhen(rf.processedAt)} · order cancelled, tag team-refund</span></div>}
      {bad.length > 0 && <div className="banner warn"><b>Cancel by hand:</b> {bad.join(' · ')}</div>}
      {canAct && (
        <div className="qc-actions">
          <button className="btn sd-call rf-go" onClick={() => onAct(o, step)}>{step === 1 ? 'Process refund' : 'Inform the customer'}</button>
          <MoreMenu items={[o.wa && step === 1 && { key: 'wa', label: 'WhatsApp', href: o.wa, external: true }, o.phone && { key: 'call', label: 'Call', href: `tel:${o.phone}` }]} />
        </div>
      )}
    </article>
  );
}

export default function RefundQueue() {
  const { user } = useStaff();
  const actor = can(user, 'confirmation');
  const isAdmin = isAdminUser(user);
  const team = useTeam(); const people = peopleFor(team, 'confirmation');
  const [q, setQ] = useUrlSearch(() => setWho('')); const qd = useDebounced(q);
  const [who, setWho] = useState('');
  const { data, error, loading, reload } = useApi('/desk/board/refundq', { q: qd, assignee: who });
  useAutoRefresh(reload, 20);
  useEffect(() => { const on = () => reload(); window.addEventListener('desk-refresh', on); return () => window.removeEventListener('desk-refresh', on); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const [toast, show] = useToast();
  const [open, setOpen] = useState(null); const [sheet, setSheet] = useState(null);
  const cols = [[1, 'Step 1 · Process refund', 'Refund the money, then press the button. The order is cancelled in Shiprocket, Shipway and Shopify (tag team-refund).'], [2, 'Step 2 · Inform the customer', 'Tell the customer the refund is done. The order then closes as Cancelled (Refunded).']];
  const total = data && data.counts ? data.counts.refundq : null;
  const all = data && data.columns ? [...(data.columns[1] || []), ...(data.columns[2] || [])] : [];
  const modes = (data && data.assign && data.assign.modes) || {};
  const assign = useAssign({ reload, show });
  const bulk = useBulkAssign({ items: all, enabled: isAdmin && (modes.refund1 !== 'off' || modes.refund2 !== 'off'), people, reload, show });
  const assignFor = (n) => { const mode = modes[`refund${n}`]; return mode && mode !== 'off' ? { mode, isAdmin, me: user.id, people, onAssign: assign } : null; };
  const [openEmpty, setOpenEmpty] = useState({});
  const emptyCol = (n) => n === 2 && !q && !who && data && (data.columns[2] || []).length === 0 && !openEmpty[2];
  const done = () => { setSheet(null); reload(); };
  return (
    <section>
      <QueueBar
        stats={total != null ? [[int(total), 'in refund queue'], ...(data ? cols.map(([n, title]) => [int((data.columns[n] || []).length), title.replace(/^Step \d · /, '').toLowerCase()]) : [])] : []}
        q={q} setQ={setQ}
        who={<WhoFilter value={who} onChange={setWho} people={isAdmin ? people : []} show={!!assignFor(1) || !!assignFor(2) || !!who} />}
        info={<span>Prepaid and partial-paid orders that have to be refunded. Use the Refund button on an order to send it here.</span>}
      />
      {bulk.bar}
      <Loading error={error} loading={loading && !data}>
        {data && (
          <div className="dq-board" style={{ gridTemplateColumns: cols.map(([n]) => (emptyCol(n) ? '44px' : 'minmax(0, 1fr)')).join(' ') }}>
            {cols.map(([n, title, hint]) => {
              const items = data.columns[n] || [];
              if (emptyCol(n)) return <button key={n} type="button" className="dq-col dq-strip" onClick={() => setOpenEmpty((m) => ({ ...m, [n]: true }))} title={`${title} is empty. Open it.`} aria-label={`${title}, empty. Open it.`}><span>Step {n} · 0</span></button>;
              return (
                <div key={n} className="dq-col pend">
                  <div className="dq-colhead ch"><h2>{title}</h2><span className="sd-count">{items.length}</span><Info label={`About ${title}`}>{hint}</Info>{assignFor(n) && <Avatars items={items} />}</div>
                  <div className="dq-cards">
                    {items.length === 0 ? <Empty title="Nothing here">{q || who ? 'No orders match this.' : n === 1 ? 'Use the Refund button on a prepaid or partial-paid order.' : 'Orders arrive here once their refund is processed.'}</Empty>
                      : items.map((o) => <RfCard key={o.orderId} o={o} step={n} canAct={actor} onAct={(ord, st) => setSheet({ order: ord, step: st })} onOpen={setOpen} assign={assignFor(n)} picked={isAdmin && assignFor(n) ? bulk.picked.includes(o.orderId) : null} onPick={isAdmin && assignFor(n) ? bulk.pick : null} />)}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Loading>
      {sheet && sheet.step === 1 && <ProcessSheet o={sheet.order} show={show} onClose={() => setSheet(null)} onDone={done} />}
      {sheet && sheet.step === 2 && <InformSheet o={sheet.order} show={show} onClose={() => setSheet(null)} onDone={done} />}
      {open && <OrderDrawer orderId={open} onClose={() => setOpen(null)} />}
      {toast}
    </section>
  );
}
