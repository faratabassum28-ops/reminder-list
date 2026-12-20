import React, { useEffect, useMemo, useState } from 'react';
import { tidyName } from '../desk/deskKit.jsx';
import { api, useApi } from '../../api.js';
import { Loading } from '../../components.jsx';
import { Sheet, useToast } from '../../deskUi.jsx';
import { fmtWhen, useAutoRefresh } from '../../flowUi.js';
import { inr, int } from '../../format.js';
import { can, useStaff } from '../../staff.jsx';
import { DueChip, Empty, LabelsProvider, OrderDrawer, PayTag, fmtPhone, notifyDesk, useClock, useDebounced, useLabels } from '../desk/shared.jsx';
import { ClosedList, History, NoteField } from './courierUi.jsx';
import { Info, SkeletonRows } from '../desk/deskKit.jsx';
import { PhoneIcon } from '../desk/shared.jsx';
import { QueueBar } from '../desk/deskBars.jsx';

const CHOICES = [
  ['wants', 'Customer still wants it', 'Adds the order to FU2. From FU1 it is due the next day. It stays open until Shipway shows Delivered or RTO.', 'good'],
  ['not_wants', 'Customer does not want it', 'Return the parcel to origin (RTO).', 'bad'],
  ['dnp', 'Did not pick up', 'Try again at the next follow-up. From FU1 a WhatsApp message is prepared for the customer.', 'warn'],
];

function NdrSheet({ o, now, offset, onClose, onDone, show }) {
  const { fu } = useLabels();
  const [choice, setChoice] = useState(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState(null); // the WhatsApp message prepared after a no-answer on FU1
  const c = o.case;
  const notDue = c.dueAt && new Date(c.dueAt).getTime() > now + offset + 60000;
  const save = async () => {
    setBusy(true);
    try {
      const r = await api.post(`/desk/ndr/${o.orderId}/submit`, { outcome: choice, note });
      notifyDesk();
      if (r && r.whatsapp) { setDraft(r.whatsapp); return; } // keep the sheet open so the team can send the message; Done closes it
      show(choice === 'wants' ? `${o.orderName}: added to ${fu('FU2')}.` : choice === 'dnp' ? (c.step < 3 ? `${o.orderName}: no answer saved. Next: ${fu(`FU${c.step + 1}`)}.` : `${o.orderName}: no response after 3 follow-ups. Return it to origin.`) : `${o.orderName}: saved.`); onDone();
    } catch (e) { show(e.message, 'err'); if (e.status === 409) onDone(); } finally { setBusy(false); }
  };
  if (draft) {
    return (
      <Sheet title={`WhatsApp message · ${o.orderName}`} onClose={onDone}>
        <p className="muted">No answer saved. Next: {fu('FU2')}. Send this message to {o.name || 'the customer'} so they can tell us a convenient time.</p>
        <p className="sd-note" style={{ whiteSpace: 'pre-wrap' }}>{draft.text}</p>
        {draft.link ? <a className="btn big" href={draft.link} target="_blank" rel="noopener noreferrer">Open WhatsApp with this message</a> : <div className="banner">This order has no valid phone number, so WhatsApp cannot open. Copy the message above instead.</div>}
        <button className="btn ghost" onClick={onDone}>Done</button>
      </Sheet>
    );
  }
  return (
    <Sheet title={`${fu(`FU${c.step}`)} · ${o.orderName}`} onClose={onClose}>
      <p className="muted">{tidyName(o.name) || 'No name'} · {inr(o.total)} · courier said: <b>{(c.ndr && c.ndr.reason) || 'Undelivered'}</b></p>
      {o.phone && <a className="btn sd-call" href={`tel:${o.phone}`}><span aria-hidden="true">☎</span> {fmtPhone(o.phone)}</a>}
      <p className="sd-q">What did the customer say?</p>
      <div className="sd-choices us-grid">
        {CHOICES.map(([k, label, hint, tone]) => {
          const off = k === 'dnp' && notDue;
          return <button key={k} className={`sd-choice ${tone} ${choice === k ? 'picked' : ''}`} disabled={off} aria-pressed={choice === k} onClick={() => setChoice(k)}><b>{label}</b><span>{off ? `Opens ${fmtWhen(c.dueAt)}` : k === 'dnp' && c.step === 3 ? 'This was the last follow-up: the parcel goes back to origin.' : hint}</span></button>;
        })}
      </div>
      <NoteField value={note} onChange={setNote} />
      <History log={c.log} />
      <button className="btn big" disabled={busy || !choice} onClick={save}>{choice ? 'Save' : 'Choose what the customer said'}</button>
    </Sheet>
  );
}

function NdrCard({ o, now, offset, canAct, onUpdate, onOpen, same = {} }) {
  const c = o.case;
  const lastNote = [...(c.log || [])].reverse().find((e) => e.note);
  const late = c.dueAt && new Date(c.dueAt).getTime() < now + offset - 2 * 3600e3;
  const ready = c.dueAt && new Date(c.dueAt).getTime() <= now + offset;
  const reason = (c.ndr && c.ndr.reason) || 'Undelivered';
  const nowAll = o.shipway && o.shipway.status && o.shipway.status !== reason ? o.shipway.status : null;
  const showReason = !(same.reason && same.reason === reason); // said once in the bar when every card carries the same words
  const nowStatus = nowAll && !(same.now && same.now === nowAll) ? nowAll : null;
  return (
    <article className={`sd-card qc ndr fu${c.step} ${late ? 'late' : ready ? 'ready' : ''} tone-${late ? 'late' : ready ? 'due' : 'ok'}`} aria-label={`${o.orderName}, NDR`}>
      <header className="qc-top">
        <button className="link" onClick={() => onOpen(o.orderId)}>{o.orderName}</button>
        <span className="qc-amt">{inr(o.collect != null ? o.collect : o.total)}</span>
        <PayTag o={o} risk={false} />
        <span className="grow" />
        <DueChip o={{ dueAt: c.dueAt, stage: 'confirm' }} now={now} offset={offset} />
      </header>
      <div className="qc-who"><b>{tidyName(o.name) || 'No name'}</b>{o.city ? <span className="qc-city">{o.city}</span> : null}</div>
      <div className="qc-item" title={o.items}>{o.items || 'Items not loaded'}</div>
      <div className="ndr-courier" title={`Latest status from the courier: ${reason}${nowAll ? ` → now ${nowAll}` : ''}${c.awb ? `. AWB ${c.awb}` : ''}`}>{showReason ? <span className="ndr-reason">{reason}</span> : null}{nowStatus ? <span className="ndr-now">{showReason ? ' → ' : ''}now {nowStatus}</span> : null}<small>{c.courier || '—'}{c.awb ? ` · ${c.awb}` : ''}</small></div>
      {c.wants && <div className="qc-last" title={`${c.wants.by}${c.wants.note ? `: ${c.wants.note}` : ''}`}>✓ Customer still wants it{c.wants.count > 1 ? ` (${c.wants.count}×)` : ''}</div>}
      {lastNote && <div className="qc-last" title={lastNote.note}>“{lastNote.note}” · {lastNote.by}</div>}
      <div className="qc-actions">
        {o.phone ? <a className="btn sd-call" href={`tel:${o.phone}`} aria-label={`Call ${fmtPhone(o.phone)}`}><PhoneIcon /> Call<span className="qc-num">{fmtPhone(o.phone).replace(/^\+91\s/, '')}</span></a> : <span className="btn ghost" aria-disabled="true">No phone number</span>}
        {canAct && <button className="btn ghost sd-update" onClick={() => onUpdate(o)}>Update status</button>}
      </div>
    </article>
  );
}

export default function NdrPage({ embedded = false }) { return <LabelsProvider><NdrInner embedded={embedded} /></LabelsProvider>; }

function NdrInner({ embedded }) {
  const { user } = useStaff();
  const { fu } = useLabels();
  const actor = can(user, 'confirmation') || can(user, 'packing'); // every team member works NDR
  const [q, setQ] = useState(''); const qd = useDebounced(q);
  const { data, error, loading, reload } = useApi('/desk/ndr', { q: qd });
  useAutoRefresh(reload, 30);
  useEffect(() => { const on = () => reload(); window.addEventListener('desk-refresh', on); return () => window.removeEventListener('desk-refresh', on); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const { now, offset } = useClock(data && data.now);
  const [sheet, setSheet] = useState(null); const [open, setOpen] = useState(null);
  const [toast, show] = useToast();
  const hours = data && data.config.ndrHours;
  const when = (i) => (!hours ? '' : i === 0 ? (hours[0] === 0 ? 'Due as soon as the courier reports it' : `Due ${hours[0]} h after the courier reports it`) : `Due ${hours[i]} h after a no-answer`);
  const hint = ['Ask the customer: do you still want this order?', 'Try again, same question.', 'Last try. A no-answer here sends the parcel back to origin.'];
  const names = useMemo(() => ['FU1', 'FU2', 'FU3'], []);
  const Wrap = embedded ? 'section' : 'div';
  const [openEmpty, setOpenEmpty] = useState({}); // an empty column the person chose to open
  const everyCard = data ? [1, 2, 3].flatMap((n) => data.columns[n] || []) : [];
  // The courier line ("Undelivered-at Source Hub", "now: …") is said once in the bar when every card carries the same words.
  const sameOf = (pick) => { const v = everyCard.map(pick); return v.length > 1 && v.every((x) => x && x === v[0]) ? v[0] : null; };
  const reasonOf = (o) => (o.case.ndr && o.case.ndr.reason) || 'Undelivered';
  const same = { reason: sameOf(reasonOf), now: sameOf((o) => (o.shipway && o.shipway.status && o.shipway.status !== reasonOf(o) ? o.shipway.status : null)) };
  const emptyCol = (i) => i > 0 && !q && data && (data.columns[i + 1] || []).length === 0 && !openEmpty[i];
  const overdue = data ? (data.overdue != null ? data.overdue : Object.values(data.columns || {}).flat().filter((o) => o.case && o.case.dueAt && new Date(o.case.dueAt).getTime() < now + offset - 2 * 3600e3).length) : 0;
  return (
    <Wrap className={embedded ? undefined : 'sd'}>
      {!embedded && <h1 className="sr-only">Non-Delivery Report (NDR)</h1>}
      <QueueBar
        stats={data ? [[int(data.counts.open), 'open NDRs'], [int(data.counts.due), 'due now', data.counts.due ? 'warn' : ''], [int(overdue), 'overdue', overdue ? 'bad' : ''], [int(data.counts.resolved), 'closed']] : []}
        q={q} setQ={setQ}
        info={<span>Parcels the courier could not deliver, taken from Shipway. Call the customer in three follow-ups. If they still want it, the order goes to {fu('FU2')} (next day when marked in {fu('FU1')}). If they do not pick up in {fu('FU1')}, a WhatsApp message is prepared. Follow-ups never fall due after 7 PM: they open at 9 AM the next day. A case closes only when Shipway shows Delivered or RTO.</span>}
      >
        {(same.reason || same.now) && <span className="ndr-common" title="The same on every card below">Courier: {same.reason ? <b>{same.reason}</b> : null}{same.now ? <>{same.reason ? ' → ' : ''}now <b>{same.now}</b></> : null}</span>}
      </QueueBar>
      {loading && !data && !error && <SkeletonRows cards n={6} />}
      <Loading error={error} loading={false}>
        {data && (
          <>
            <div className="dq-board" style={{ gridTemplateColumns: names.map((_, i) => (emptyCol(i) ? '44px' : 'minmax(0, 1fr)')).join(' ') }}>
              {names.map((canon, i) => {
                const items = data.columns[i + 1] || [];
                if (emptyCol(i)) return <button key={canon} type="button" className="dq-col dq-strip" onClick={() => setOpenEmpty((m) => ({ ...m, [i]: true }))} title={`${fu(canon)} is empty. Open it.`} aria-label={`${fu(canon)}, empty. Open it.`}><span>{fu(canon)} · 0</span></button>;
                return (
                  <div key={canon} className={`dq-col fu${i + 1}`}>
                    <div className="dq-colhead ch">
                      <h2>{fu(canon)}</h2><span className={`sd-count ${items.length ? 'hot' : ''}`}>{items.length}</span>
                      <Info label={`About ${fu(canon)}`}><span><b>When:</b> {when(i)}</span><span><b>What to do:</b> {hint[i]}</span></Info>
                    </div>
                    <div className="dq-cards">
                      {items.length === 0 ? <Empty title="Nothing here">{q ? 'No orders match this.' : i === 0 ? 'When Shipway reports a parcel as undelivered, it appears here by itself.' : 'Cards arrive here after a no-answer in the column before.'}</Empty>
                        : items.map((o) => <NdrCard key={o.case.id} o={o} now={now} offset={offset} canAct={actor} onUpdate={setSheet} onOpen={setOpen} same={same} />)}
                    </div>
                  </div>
                );
              })}
            </div>
            <ClosedList items={data.resolved} onOpen={setOpen} />
          </>
        )}
      </Loading>
      {sheet && <NdrSheet o={sheet} now={now} offset={offset} show={show} onClose={() => setSheet(null)} onDone={() => { setSheet(null); reload(); }} />}
      {open && <OrderDrawer orderId={open} onClose={() => setOpen(null)} />}
      {toast}
    </Wrap>
  );
}
