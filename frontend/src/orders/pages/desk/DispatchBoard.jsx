import React, { useEffect, useMemo, useRef, useState } from 'react';
import { tidyName } from './deskKit.jsx';
import { stamp24 } from "../../../utils/time24.js";
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { api, useApi } from '../../api.js';
import { Loading } from '../../components.jsx';
import { Sheet, useToast } from '../../deskUi.jsx';
import { duration, fmtWhen, useAutoRefresh } from '../../flowUi.js';
import { inr } from '../../format.js';
import { can, useStaff } from '../../staff.jsx';
import { AssigneeChip, MoreMenu, itemsShort } from './deskKit.jsx';
import { PROVIDERS, ProviderBadge, providerLabel, providerStyle, providerMeta } from '../../providers.jsx';

// What the courier's refusal means and what to do about it. The courier decides, not this app: a manifest only works on an order
// that is ready for pickup at the courier.
function manifestHint(prov, message) {
  const m = String(message || '').toLowerCase();
  if (prov === 'shipway' && /only for processed|processed orders/.test(m)) return 'In Shipway this order is not "Processed" yet. Process it there first (assign the courier and generate the AWB / label), then create the manifest again.';
  if (prov === 'shiprocket' && /shows it as "(rto[^"]*|[^"]*(delivered|in transit|out for delivery|cancel)[^"]*)"/.test(m)) return 'This shipment has already left or is coming back, so it cannot be manifested. Do not create another manifest: wait for it, or reship it with a new AWB (new shipment in Shiprocket), or cancel the order here.';
  if (prov === 'shiprocket' && /manifest not generated/.test(m)) return 'In Shiprocket the order needs an AWB and a scheduled pickup before a manifest can be made. Generate the pickup in Shiprocket, then try again (an order already on a manifest is refused too).';
  if (/not serviceable/.test(m)) return 'The courier cannot pick up from or deliver to this pincode. Change the courier in the courier\'s dashboard.';
  return '';
}
import { AssigneeRow, Empty, Info, MultiPhotoField, OrderDrawer, PayTag, RefundButton, WhoFilter, Workload, notifyDesk, peopleFor, useAssign, useClock, useDebounced, useLabels, useRefund, useTeam, warnNotCancelled, useUrlSearch } from './shared.jsx';
import { scoped } from '../../brand.js';

// The four steps of the Dispatch queue, in the order the team works an order. The page shows ONE step at a time.
// `hint` is what to do on this step. It sits behind the little "i" next to the step title, so it takes no room on the page.
const COLS = [
  { key: 'slip', label: 'stepSlip', num: 1, sub: 'Print the slip, choose the service', hint: (L) => `Print the slip and stick it on the box. Then press ${doneLabel('slip', L)} and choose which service ships this order (${PROVIDERS.map(providerLabel).join(' or ')}). The AWB is fetched from that service. If it has none yet, you type the AWB and courier for this order.` },
  { key: 'manifest', label: 'stepManifest', num: 2, sub: 'One manifest per courier', hint: (L, pl) => (pl === 'Shiprocket' ? `Shiprocket orders: create the manifest inside Shiprocket. This page reads it from Shiprocket by itself (or press Fetch from Shiprocket) and the order moves on to ${L('stepPacked')}. Nothing is created here.` : `Every order here needs an AWB and a courier name. Fetch the AWB from ${pl || 'the service'} or type it by hand. Then press Schedule pickup / Manifest, choose the courier and tick the orders. They move on to ${L('stepPacked')}.`) },
  { key: 'packed', label: 'stepPacked', num: 3, sub: 'Pack the box, then mark it packed', hint: (L, pl) => `${pl === 'Shiprocket' ? 'Press Fetch manifest to read the manifests from Shiprocket. ' : ''}Orders are grouped by manifest. Pack every box of a manifest, then press ${L('btnDone')} once on that manifest, or tick several manifests (filter by date or delivery partner first) and pack them together. Any number of orders can be packed. No photo is needed.` },
  { key: 'handover', label: 'stepHandover', num: 4, sub: 'Hand the manifest to the courier', hint: () => 'Each card is one manifest. Filter by date or delivery partner, tick the manifests the courier is taking, press Handover selected and upload one or more images of the manifest(s). Every order on them is handed over together.' },
];
const hm = (t) => { const [h, m] = t.split(':').map(Number); return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`; };
const whenLabel = (conf) => (conf.dayOffset === 0 ? `Working day ${hm(conf.dueTime)}` : `${conf.dayOffset} working day${conf.dayOffset === 1 ? '' : 's'} later, ${hm(conf.dueTime)}`);

// "Due Mon 12:00 · in 2h 10m" / "Overdue 1h 05m"
function Due({ dueAt, now, offset }) {
  if (!dueAt) return null;
  const ms = new Date(dueAt).getTime() - (now + offset);
  const when = new Date(dueAt).toLocaleString('en-IN', { weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false, hourCycle: 'h23', timeZone: 'Asia/Kolkata' });
  if (ms >= 0) return <span className="sd-due wait" title={`Due ${fmtWhen(dueAt)}`}>{when} · in {duration(ms)}</span>;
  return <span className="sd-due late" title={`Was due ${fmtWhen(dueAt)}`}>Overdue {duration(-ms)}</span>;
}

// How long ago, in plain words.
const agoLabel = (at) => {
  const m = Math.max(0, Math.round((Date.now() - new Date(at).getTime()) / 60000));
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
};

// The AWB of an order. Typed by the team, or fetched from the order's own service (saved on the order), else what the service last showed.
// "DONE" in capitals says nothing about what is being done: name the action instead (a custom name set in Settings is kept).
const doneLabel = (key, L) => { const v = String(L('btnDone') || '').trim(); if (v && v.toLowerCase() !== 'done') return v; return ({ slip: 'Label done', manifest: 'Manifest done', packed: 'Mark packed', handover: 'Mark handed over' })[key] || 'Done'; };
const awbOf = (o) => (o.dq.awb && o.dq.awb.awb) || o.dq.suggestedAwb || (o.dq.shipCheck && o.dq.shipCheck.state === 'awb_ready' && o.dq.shipCheck.awb) || (o.dq.packed && o.dq.packed.awb) || '';
const awbCourierOf = (o) => (o.dq.awb && o.dq.awb.awb ? o.dq.awb.courier : '') || o.dq.suggestedCourier || (o.dq.shipCheck && o.dq.shipCheck.state === 'awb_ready' && o.dq.shipCheck.courier) || (o.dq.packed && o.dq.packed.courier) || '';
const otherService = (p) => (PROVIDERS.length === 2 ? PROVIDERS.find((x) => x !== p) : null); // "switch" only makes sense with exactly two services

// Three plain groups, so nobody has to learn six statuses: AWB is here / AWB is not here yet / something is wrong.
const courierCancelled = (o) => { const c = o.dq && o.dq.shipCheck; return !!c && (c.state === 'cancelled' || /cancel/i.test(c.status || '')); };
const awbGroup = (o) => {
  if (courierCancelled(o)) return 'problem'; // a cancelled shipment is a problem even when it already has an AWB
  if (awbOf(o)) return 'ready';
  const c = o.dq.shipCheck;
  return c && (c.state === 'cancelled' || c.state === 'not_found') ? 'problem' : 'noawb';
};
const AWB_CHIPS = [['', 'All'], ['ready', '✓ AWB ready'], ['noawb', '⏳ No AWB yet'], ['problem', '⚠ Problem']];

// What is going on with an order that has no AWB yet, in plain words, with the next thing to do. "Type AWB" is always there: when the service has none, the team types it.
function ShipLine({ o, prov, canAct, busy, fetching, onFetch, onCancel, onSwitch, onType }) {
  const c = o.dq.shipCheck; const pl = providerLabel(prov || 'shipway'); const other = otherService(prov || 'shipway');
  const when = c && c.at ? <small className="ship-when" title={stamp24(c.at, true)}>checked {agoLabel(c.at)}</small> : null;
  const fetchBtn = canAct && <button className="btn ghost ship-act" disabled={busy || fetching} onClick={() => onFetch(o)}>{fetching ? 'Fetching…' : '↻ Fetch AWB'}</button>;
  const typeBtn = canAct && onType && <button className="btn good ship-act" disabled={busy || fetching} onClick={() => onType(o)}>✎ Type AWB</button>;
  if (fetching) return <div className="ship-line wait"><span><span className="dq-spin" aria-hidden="true" /> <b>Fetching the AWB from {pl}…</b></span></div>;
  if (c && c.state === 'cancelled') return (
    <div className="ship-line bad"><span><b>Cancelled in {pl}.</b> It will never get an AWB. Cancel it here too.</span>{when}
      {canAct && <button className="btn ghost ship-act" disabled={busy} onClick={() => onCancel(o)}>Cancel here too</button>}
    </div>);
  if (c && c.state === 'not_found') return (
    <div className="ship-line bad"><span><b>This order is not in {pl}.</b>{other ? ` Was it booked with ${providerLabel(other)}?` : ' Create the shipment there, or type the AWB.'}</span>{when}
      {canAct && other && onSwitch && <button className="btn ghost ship-act" disabled={busy} onClick={() => onSwitch(o)}>⇄ Use {providerLabel(other)}</button>}
      {fetchBtn}{typeBtn}
    </div>);
  if (c && c.state === 'error') return <div className="ship-line idle"><span><b>Could not reach {pl}.</b>{c.status ? ` ${c.status}.` : ''} Try again in a minute, or type the AWB.</span>{when}{fetchBtn}{typeBtn}</div>;
  return (
    <div className="ship-line wait"><span><b>No AWB yet.</b> {pl} has none for this order. Press Fetch AWB to ask again, or type the AWB.</span>{when}{fetchBtn}{typeBtn}</div>
  );
}

// Above the Schedule pickup / Manifest cards of one service: one button to fetch every AWB, and four simple filters with counts.
function PackedBar({ pl, items, filter, setFilter, onCheck, checking, canCheck }) {
  const counts = items.reduce((m, o) => { const k = awbGroup(o); m[k] = (m[k] || 0) + 1; return m; }, {});
  const latest = items.reduce((t, o) => (o.dq.shipCheck && o.dq.shipCheck.at && new Date(o.dq.shipCheck.at) > t ? new Date(o.dq.shipCheck.at) : t), new Date(0));
  return (
    <div className="ship-bar">
      <div className="dq-filterrow">
        <span className="dq-filterlabel">Show:</span>
        <div className="ship-chips" role="group" aria-label={`Filter ${pl} orders`}>
          {AWB_CHIPS.map(([key, label]) => { const n = key === '' ? items.length : counts[key] || 0; return <button key={key || 'all'} className={`ship-chip ${key} ${filter === key ? 'on' : ''} ${n === 0 && key ? 'zero' : ''}`} aria-pressed={filter === key} onClick={() => setFilter(key)}>{label}<b>{n}</b></button>; })}
        </div>
        {canCheck && <button className="btn good ship-check" disabled={checking || !items.length} onClick={onCheck}>{checking ? 'Fetching…' : pl === 'Shiprocket' ? '↻ Fetch from Shiprocket' : `↻ Fetch all AWBs from ${pl}`}</button>}
      </div>
      {latest.getTime() > 0 && <small className="muted">Last checked {agoLabel(latest)}. It also refreshes by itself.</small>}
    </div>
  );
}

// One line per order for long steps (20 or more orders): same actions as the card, DONE on the right, the rest in the ⋯ menu.
function ListRow({ o, col, now, offset, canAct, busy, noDone, sel, onDone, onHold, onCancel, onSwitch, onOpen, assign }) {
  const { L } = useLabels();
  const rf = useRefund(o, canAct);
  const it = itemsShort(o.items);
  const late = o.dq.dueAt && new Date(o.dq.dueAt).getTime() < now + offset;
  const prov = col.key !== 'slip' ? o.dq.provider : null;
  const other = otherService(prov || 'shipway');
  const awb = awbOf(o);
  return (
    <div className={`dq-lrow ${late ? 'late' : ''} ${courierCancelled(o) ? 'problem' : ''}`} style={prov ? providerStyle(prov) : undefined}>
      {sel && <input type="checkbox" className="dq-pick" checked={sel.checked} onChange={sel.onToggle} aria-label={`Select ${o.orderName}`} />}
      <span className="lr-id"><button className="link" onClick={() => onOpen(o.orderId)}>{o.orderName}</button><PayTag o={o} /></span>
      <span className="lr-who"><b>{tidyName(o.name) || 'No name'}</b>{o.city ? <span className="muted"> · {o.city}</span> : null}</span>
      <span className="lr-items muted" title={it.full}>{it.main}{it.extra ? ` +${it.extra}` : ''}</span>
      {awb && <span className="lr-awb muted">AWB {awb}</span>}
      {courierCancelled(o) && <span className="lr-warn" role="alert" title={`${providerLabel(prov || 'shipway')} shows ${o.dq.shipCheck.status || 'Cancelled'}. This order may have been cancelled there. Check it before packing.`}>{providerLabel(prov || 'shipway')} shows {o.dq.shipCheck.status || 'Cancelled'}</span>}
      <span className="lr-amt">{inr(o.total)}</span>
      <span className="lr-due"><Due dueAt={o.dq.dueAt} now={now} offset={offset} /></span>
      {assign && <AssigneeChip o={o} {...assign} />}
      {canAct && !noDone && <button className="btn good dq-done" disabled={busy} onClick={() => onDone(o, col.key)}>{busy ? 'Saving…' : doneLabel(col.key, L)}</button>}
      {canAct && <MoreMenu items={[o.wa && { key: 'wa', label: 'WhatsApp', href: o.wa, external: true }, { key: 'hold', label: 'Hold', onClick: () => onHold(o) }, rf.item, col.key === 'manifest' && other && onSwitch && { key: 'sw', label: `Use ${providerLabel(other)}`, onClick: () => onSwitch(o) }, { key: 'cancel', label: 'Cancel order', danger: true, onClick: () => onCancel(o) }]} />}
      {rf.sheet}
    </div>
  );
}

function Card({ o, col, title, now, offset, canAct, busy, fetching, noDone, sel, onDone, onHold, onCancel, onSwitch, onFetch, onType, onOpen, assign }) {
  const { L } = useLabels();
  const rf = useRefund(o, canAct);
  const late = o.dq.dueAt && new Date(o.dq.dueAt).getTime() < now + offset;
  const manifestCol = col.key === 'manifest'; const packedCol = col.key === 'packed'; const handoverCol = col.key === 'handover';
  const awb = awbOf(o); const courier = awbCourierOf(o);
  const prov = col.key !== 'slip' ? o.dq.provider : null; // chosen when the slip was marked done
  const pl = providerLabel(prov || 'shipway');
  const other = otherService(prov || 'shipway');
  const mid = o.dq.manifest && o.dq.manifest.id;
  return (
    <article className={`sd-card dispatch dq-card ${late ? 'late' : ''} ${sel && sel.checked ? 'selected' : ''} ${prov ? `prov-${prov}` : ''}`} style={prov ? providerStyle(prov) : undefined} aria-label={`${o.orderName}, ${title}${prov ? `, ${pl}` : ''}`}>
      <header>
        <div className="sd-id">
          {sel && <input type="checkbox" className="dq-pick" checked={sel.checked} onChange={sel.onToggle} aria-label={`Select ${o.orderName}`} />}
          <button className="link" onClick={() => onOpen(o.orderId)}>{o.orderName}</button>
          <PayTag o={o} />{o.partial && <span className="sd-pay part">{L('payPartial')}</span>}{o.replacementOf && <span className="sd-pay part" title={`Balance order of ${o.replacesName}${o.paidEarlier ? `: ${inr(o.paidEarlier)} already received there` : ''}`}>Partial -C{o.paidEarlier ? ` · ${inr(o.paidEarlier)} paid` : ''}</span>}<ProviderBadge provider={prov} />
        </div>
        <Due dueAt={o.dq.dueAt} now={now} offset={offset} />
      </header>
      <div className="sd-who"><b>{tidyName(o.name) || 'No name'}</b>{o.city ? <span className="muted"> · {o.city}</span> : null}</div>
      <div className="sd-line"><span className="sd-amt">{inr(o.total)}</span><span className="sd-items" title={o.items}>{o.items || 'Items not loaded'}</span></div>
      {col.key === 'slip' && o.dq.stepAt && <div className="sd-foot"><span title="When this order reached Generate label">🕒 Came <b>{fmtWhen(o.dq.stepAt)}</b></span></div>}
      {manifestCol && (awb
        ? <div className={`ship-line ${courier ? 'ok' : 'wait'}`}><span>{courier ? '✓' : '⚠'} <b>AWB {awb}</b>{courier ? ` · ${courier}` : ' · courier name missing'}{o.dq.awb && o.dq.awb.source === 'manual' ? ' · typed' : ''}</span>
          {canAct && onType && <button className="btn ghost ship-act" disabled={busy} onClick={() => onType(o)}>{courier ? '✎ Change' : '✎ Add courier'}</button>}</div>
        : <ShipLine o={o} prov={prov} canAct={canAct} busy={busy} fetching={fetching} onFetch={onFetch} onCancel={onCancel} onSwitch={onSwitch} onType={onType} />)}
      {packedCol && <div className="sd-foot"><span>AWB <b>{awb || '—'}</b>{courier ? ` · ${courier}` : ''}{mid ? <> · Manifest <b>{mid}</b></> : ''}</span></div>}
      {handoverCol && (awb ? <div className="sd-foot"><span>AWB <b>{awb}</b>{courier ? ` · ${courier}` : ''}</span></div> : <div className="sd-foot warn"><span>No AWB saved</span></div>)}
      {manifestCol && prov === 'shiprocket' && awb && o.dq.shipCheck && /cancel/i.test(o.dq.shipCheck.status || '') && <div className="ship-line bad" role="alert"><span><b>Shiprocket shows {o.dq.shipCheck.status}.</b> This order may have been cancelled there. Check it before packing.</span></div>}
      {manifestCol && prov === 'shiprocket' && awb && !(o.dq.shipCheck && /cancel/i.test(o.dq.shipCheck.status || '')) && <div className="sd-foot"><span>⏳ Waiting for the manifest to be created in Shiprocket{o.dq.shipCheck && o.dq.shipCheck.status ? <> · Shiprocket shows <b>{o.dq.shipCheck.status}</b></> : ''}. It moves to {L('stepPacked')} by itself.</span></div>}
      {manifestCol && prov !== 'shiprocket' && o.dq.manifestError && <div className="sd-foot warn" role="alert"><span>{pl} rejected it for the manifest: <b>{o.dq.manifestError.message}</b>{manifestHint(prov || 'shipway', o.dq.manifestError.message) && <span className="muted"> — {manifestHint(prov || 'shipway', o.dq.manifestError.message)}</span>}</span></div>}
      {o.collect > 0 && Math.round(o.collect) !== Math.round(o.total || 0) && <div className="sd-foot"><span className="sd-collect-tag">Collect {inr(o.collect)}</span></div>}
      {(assign || (canAct && !noDone)) && (
        <div className="dq-row">
          {assign && <AssigneeRow o={o} {...assign} />}
          {canAct && !noDone && <button className="btn good dq-done" disabled={busy} onClick={() => onDone(o, col.key)}>{busy ? 'Saving…' : doneLabel(col.key, L)}</button>}
        </div>
      )}
      {canAct && (
        <div className="dq-row dq-actions dq-actions-menu">
          <span className="grow" />
          <MoreMenu items={[o.wa && { key: 'wa', label: 'WhatsApp', href: o.wa, external: true }, { key: 'hold', label: 'Hold', onClick: () => onHold(o) }, rf.item, manifestCol && other && onSwitch && { key: 'sw', label: `Use ${providerLabel(other)}`, onClick: () => onSwitch(o) }, { key: 'cancel', label: 'Cancel order', danger: true, onClick: () => onCancel(o) }]} />
        </div>
      )}
      {rf.sheet}
    </article>
  );
}

// A card in the "On hold" section: why it is held, who held it, and the way out (Resume or Cancel).
function HeldCard({ o, now, offset, canAct, busy, onResume, onCancel, onOpen }) {
  const { L } = useLabels();
  const h = o.dq.hold;
  const ms = now + offset - new Date(h.at).getTime();
  return (
    <article className={`sd-card dispatch dq-card held ${o.dq.provider ? `prov-${o.dq.provider}` : ''}`} aria-label={`${o.orderName}, on hold`}>
      <header>
        <div className="sd-id"><button className="link" onClick={() => onOpen(o.orderId)}>{o.orderName}</button><PayTag o={o} />{o.partial && <span className="sd-pay part">{L('payPartial')}</span>}{o.replacementOf && <span className="sd-pay part" title={`Balance order of ${o.replacesName}`}>Partial -C</span>}<ProviderBadge provider={o.dq.provider} /></div>
        <span className="sd-due wait" title={`On hold since ${fmtWhen(h.at)}`}>On hold {duration(Math.max(0, ms))}</span>
      </header>
      <div className="sd-who"><b>{tidyName(o.name) || 'No name'}</b>{o.city ? <span className="muted"> · {o.city}</span> : null}</div>
      <div className="sd-line"><span className="sd-amt">{inr(o.total)}</span><span className="sd-items" title={o.items}>{o.items || 'Items not loaded'}</span></div>
      <div className="dq-note"><b>Note</b> “{h.note}”<span className="muted"> · {h.byName}, {fmtWhen(h.at)} · was at {L(STEP_KEYS[h.step] || 'stepSlip')}</span></div>
      {canAct && (
        <div className="dq-row dq-actions">
          <button className="btn good dq-resume" disabled={busy} onClick={() => onResume(o)}>▶ Resume</button>
          <button className="btn ghost dq-cancel" disabled={busy} onClick={() => onCancel(o)}>Cancel order</button>
        </div>
      )}
    </article>
  );
}
export const STEP_KEYS = { slip: 'stepSlip', manifest: 'stepManifest', packed: 'stepPacked', handover: 'stepHandover' };

// ---------------------------------------------------------------- hold and cancel forms
function HoldSheet({ order: o, show, onClose, onDone }) {
  const [note, setNote] = useState(''); const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try { await api.post(`/desk/dispatch/${o.orderId}/hold`, { note: note.trim() }); notifyDesk(); show(`${o.orderName} is on hold. Its deadline is paused.`); onDone(); }
    catch (e) { show(e.message, 'err'); if (e.status === 409) onDone(); } finally { setBusy(false); }
  };
  return (
    <Sheet title={`Put on hold · ${o.orderName}`} onClose={onClose}>
      <p className="muted">{tidyName(o.name) || 'No name'} · {inr(o.total)}. The order stays at its step but moves to “On hold”, and its deadline stops until someone resumes it.</p>
      <label className="sheet-label" htmlFor="hold-note">Why is it on hold? (required)</label>
      <textarea id="hold-note" className="sd-text" rows={3} maxLength={300} autoFocus value={note} onChange={(e) => setNote(e.target.value)} placeholder="For example: customer asked to change the address; item out of stock" />
      <button className="btn big good" disabled={busy || note.trim().length < 3} onClick={submit}>{busy ? 'Saving…' : note.trim().length < 3 ? 'Write a note to put on hold' : 'Put on hold'}</button>
    </Sheet>
  );
}

export function ResumeSheet({ order: o, show, onClose, onDone }) {
  const [note, setNote] = useState(''); const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try { await api.post(`/desk/dispatch/${o.orderId}/resume`, { note: note.trim() }); notifyDesk(); show(`${o.orderName} resumed. Its deadline starts again now.`); onDone(); }
    catch (e) { show(e.message, 'err'); if (e.status === 409) onDone(); } finally { setBusy(false); }
  };
  return (
    <Sheet title={`Resume · ${o.orderName}`} onClose={onClose}>
      <p className="muted">Held for: “{o.dq.hold.note}”. After resuming it goes back to its column and the deadline counts from now.</p>
      <label className="sheet-label" htmlFor="resume-note">Note (optional)</label>
      <textarea id="resume-note" className="sd-text" rows={2} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Anything the next person should know" />
      <button className="btn big good" disabled={busy} onClick={submit}>{busy ? 'Saving…' : 'Resume order'}</button>
    </Sheet>
  );
}

export function CancelSheet({ order: o, reasons, show, onClose, onDone }) {
  const [pick, setPick] = useState(''); const [typed, setTyped] = useState(''); const [note, setNote] = useState(''); const [busy, setBusy] = useState(false);
  const other = pick === 'Other';
  const reason = other ? typed.trim() : pick;
  const ok = reason.length >= 2 && note.trim().length >= 3;
  const submit = async () => {
    setBusy(true);
    try { const r = await api.post(`/desk/dispatch/${o.orderId}/cancel`, { reason, note: note.trim() }); notifyDesk(); show(`${o.orderName} cancelled.`); warnNotCancelled(o.orderName, r.cancelResult); onDone(); }
    catch (e) { show(e.message, 'err'); if (e.status === 409) onDone(); } finally { setBusy(false); }
  };
  return (
    <Sheet title={`Cancel order · ${o.orderName}`} onClose={onClose}>
      <p className="muted">{tidyName(o.name) || 'No name'} · {inr(o.total)}. The order leaves the dispatch queue and goes to Cancelled.{o.partial ? ` ${inr(o.partial.amount)} was already received: a refund will show as due.` : ''}</p>
      <p className="sd-q">Why is {o.orderName} being cancelled?</p>
      <div className="reasons" role="radiogroup" aria-label="Cancellation reason">
        {reasons.map((r) => <button key={r} role="radio" aria-checked={pick === r} className={`reason-opt ${pick === r ? 'on' : ''}`} onClick={() => setPick(r)}>{r}</button>)}
        {!reasons.includes('Other') && <button role="radio" aria-checked={other} className={`reason-opt ${other ? 'on' : ''}`} onClick={() => setPick('Other')}>Other</button>}
      </div>
      {other && <input type="text" placeholder="Type the reason" value={typed} maxLength={120} onChange={(e) => setTyped(e.target.value)} autoFocus />}
      <label className="sheet-label" htmlFor="dc-note">Note (required)</label>
      <textarea id="dc-note" className="sd-text" rows={3} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} placeholder="What happened? The next person will read this" />
      <button className="btn big danger" disabled={busy || !ok} onClick={submit}>{busy ? 'Saving…' : !reason ? 'Choose a reason' : note.trim().length < 3 ? 'Write a note to cancel' : 'Cancel this order'}</button>
    </Sheet>
  );
}

// ---------------------------------------------------------------- forms
// The AWB and courier fields, used when the service has no AWB for an order and the person types it. Same form on the slip sheet and on the card.
function AwbForm({ order: o, pl, initial, busy, onSave, saveText = 'Save AWB' }) {
  const [awb, setAwb] = useState((initial && initial.awb) || ''); const [courier, setCourier] = useState((initial && initial.courier) || '');
  const okAwb = awb.replace(/\s/g, '').length >= 5; const okCourier = courier.trim().length >= 2;
  return (
    <div className="awb-form">
      <div className="row">
        <div><label className="sheet-label" htmlFor={`awb-${o.orderId}`}>AWB number</label><input id={`awb-${o.orderId}`} type="text" autoCapitalize="characters" autoComplete="off" maxLength={40} value={awb} onChange={(e) => setAwb(e.target.value)} placeholder="From the label" autoFocus /></div>
        <div><label className="sheet-label" htmlFor={`cr-${o.orderId}`}>Courier</label><input id={`cr-${o.orderId}`} type="text" autoComplete="off" maxLength={60} value={courier} onChange={(e) => setCourier(e.target.value)} placeholder="For example Delhivery" /></div>
      </div>
      <button className="btn big good" disabled={busy || !okAwb || !okCourier} onClick={() => onSave(awb, courier)}>{busy ? 'Saving…' : !okAwb ? `Type the ${pl} AWB` : !okCourier ? 'Type the courier name' : saveText}</button>
    </div>
  );
}

// Generate label DONE: the team says which service this order ships from. It cannot be skipped: the server refuses a slip without it.
// The moment a service is pressed, the order is saved with it and the AWB is fetched from THAT service. If the service has no AWB yet, the sheet asks for it by hand.
function ProviderSheet({ order: o, show, onClose, onDone, onGoNext }) {
  const { L } = useLabels();
  const [busy, setBusy] = useState('');
  const [res, setRes] = useState(null); // after a choice: { provider, phase: 'fetching' | 'ok' | 'none' | 'err' | 'typed', awb, courier, msg }
  const [saving, setSaving] = useState(false);
  // One call does it all: the server fetches the AWB from the chosen service (asking Shiprocket to assign a courier when it has none) and only then moves the
  // order on. With no AWB the order stays at the Generate label step and the reason comes back as the error.
  const choose = async (provider) => {
    setBusy(provider); setRes({ provider, phase: 'fetching' });
    try {
      const r = await api.post(`/desk/dispatch/${o.orderId}/slip`, { provider });
      notifyDesk();
      setRes({ provider, phase: 'ok', awb: r.awb || '', courier: r.courier || '', assigned: !!r.assigned });
    } catch (e) {
      if (e.status === 422) setRes({ provider, phase: 'none', msg: e.message });
      else { setRes(null); show(e.message, 'err'); if (e.status === 409) onDone(); }
    } finally { setBusy(''); }
  };
  const saveTyped = async (awb, courier) => {
    setSaving(true);
    try { await api.post(`/desk/dispatch/${o.orderId}/slip`, { provider: res.provider, awb, courier }); notifyDesk(); setRes((r) => ({ ...r, phase: 'typed', awb: awb.replace(/\s/g, '').toUpperCase(), courier: courier.trim() })); }
    catch (e) { show(e.message, 'err'); } finally { setSaving(false); }
  };
  if (res) {
    const pl = providerLabel(res.provider); const working = res.phase === 'fetching'; const has = res.phase === 'ok' || res.phase === 'typed';
    return (
      <Sheet title={`${o.orderName} · ${pl}`} onClose={onDone}>
        <ol className="dq-progress" aria-live="polite">
          <li className={has ? 'ok' : working ? 'run' : 'wait'}><i>{has ? '✓' : working ? <span className="dq-spin" aria-hidden="true" /> : '⏳'}</i><span><b>{has ? 'Generate label done' : 'Generate label not done yet'}</b> · {pl} chosen</span></li>
          <li className={working ? 'run' : has ? 'ok' : 'wait'}>
            <i>{working ? <span className="dq-spin" aria-hidden="true" /> : has ? '✓' : '⏳'}</i>
            <span>
              {working && <b>Fetching the AWB from {pl}… {res.provider === 'shiprocket' ? 'If it has none, a courier is assigned for you.' : ''}</b>}
              {res.phase === 'ok' && <><b>{res.assigned ? `Courier assigned in ${pl}` : 'AWB found'}</b> · {res.awb}{res.courier ? ` · ${res.courier}` : ''}</>}
              {res.phase === 'typed' && <><b>AWB saved</b> · {res.awb} · {res.courier}</>}
              {res.phase === 'none' && <><b>No AWB from {pl} yet, so the order stays here.</b> {res.msg} Fix it in {pl} and try again, or type the AWB below.</>}
              {res.phase === 'err' && <><b>Could not reach {pl}.</b> {res.msg} Type the AWB below, or try again.</>}
            </span>
          </li>
        </ol>
        {(res.phase === 'none' || res.phase === 'err') && <>
          <AwbForm order={o} pl={pl} busy={saving} onSave={saveTyped} />
          <button className="btn ghost" disabled={saving || !!busy} onClick={() => choose(res.provider)}>↻ Try {pl} again</button>
        </>}
        {has && <p className="muted">The order is now in {L('stepManifest')}.</p>}
        {has && <button className="btn big good" onClick={onGoNext}>{`Go to ${L('stepManifest')}`}</button>}
        <button className="btn ghost" disabled={working || saving} onClick={onDone}>Stay here</button>
      </Sheet>
    );
  }
  return (
    <Sheet title={`${L('stepSlip')} done · ${o.orderName}`} onClose={onClose}>
      <p className="muted">{tidyName(o.name) || 'No name'} · {inr(o.total)}</p>
      <p className="sd-q">Which service is shipping this order? <Info>Press one. The AWB is fetched from that service straight away (Shiprocket assigns a courier if the order has none). If there is still none you will be asked to type it, and the order stays here until you do. Your choice shows on the card from here on and decides where the manifest is made.</Info></p>
      <div className="prov-pick" role="group" aria-label="Shipping service">
        {PROVIDERS.map((p) => (
          <button key={p} className={p} style={providerStyle(p)} disabled={!!busy} onClick={() => choose(p)}>
            <b>{busy === p ? 'Saving…' : providerLabel(p)}</b>
            <small>{providerMeta(p).hint}</small>
          </button>
        ))}
      </div>
    </Sheet>
  );
}

// Several orders at once: choose the service once; for each order the server fetches the AWB from that service (assigning a Shiprocket courier when there is none)
// and marks the slip done. An order that still has no AWB stays at the Generate label step, with the reason shown.
function BulkSlipSheet({ orders, onClose, onDone, onGoNext }) {
  const { L } = useLabels();
  const [prog, setProg] = useState(null); // { provider, finished, rows: [{ id, name, phase: 'wait' | 'run' | 'ok' | 'none' | 'fail', awb, courier, msg }] }
  const patch = (i, v) => setProg((p) => ({ ...p, rows: p.rows.map((r, k) => (k === i ? { ...r, ...v } : r)) }));
  const run = async (provider) => {
    setProg({ provider, finished: false, rows: orders.map((o) => ({ id: o.orderId, name: o.orderName, phase: 'wait' })) });
    for (let i = 0; i < orders.length; i++) {
      const o = orders[i];
      patch(i, { phase: 'run' });
      // The server fetches the AWB (assigning a Shiprocket courier if there is none) and moves the order on. No AWB: it stays at the Generate label step (422).
      try { const r = await api.post(`/desk/dispatch/${o.orderId}/slip`, { provider }); patch(i, { phase: 'ok', awb: r.awb, courier: r.courier || '', assigned: !!r.assigned }); }
      catch (e) { patch(i, e.status === 422 ? { phase: 'none', msg: e.message } : { phase: 'fail', msg: e.message }); }
    }
    setProg((p) => ({ ...p, finished: true }));
    notifyDesk();
  };
  if (prog) {
    const pl = providerLabel(prog.provider); const n = (ph) => prog.rows.filter((r) => r.phase === ph).length;
    const moved = n('ok');
    return (
      <Sheet title={`${orders.length} orders · ${pl}`} onClose={onDone}>
        <p aria-live="polite"><b>{prog.finished ? 'Done' : 'Working…'}</b> · {n('ok')} with AWB{n('none') ? ` · ${n('none')} still without an AWB` : ''}{n('fail') ? ` · ${n('fail')} failed` : ''}</p>
        <ul className="dq-list" aria-label="Progress">
          {prog.rows.map((r) => (
            <li key={r.id}>
              <b>{r.name}</b>
              <span>
                {r.phase === 'wait' && 'Waiting…'}
                {r.phase === 'run' && <><span className="dq-spin" aria-hidden="true" /> Saving…</>}
                {r.phase === 'ok' && `✓ AWB ${r.awb}${r.courier ? ` · ${r.courier}` : ''}${r.assigned ? ' (courier assigned)' : ''}`}
                {r.phase === 'none' && `⏳ No AWB yet, stays at ${L('stepSlip')}. ${(r.msg || '').replace(/^No AWB for order #\d+ from [^.]*\. It stays at [^.]*\.\s*/, '')}`}
                {r.phase === 'fail' && `⚠ ${r.msg}`}
              </span>
            </li>
          ))}
        </ul>
        {prog.finished && moved > 0 && <p className="muted">{moved} {moved === 1 ? 'order is' : 'orders are'} now in {L('stepManifest')}.</p>}
        {prog.finished && moved > 0 && <button className="btn big good" onClick={onGoNext}>Go to {L('stepManifest')}</button>}
        <button className="btn ghost" disabled={!prog.finished} onClick={onDone}>{prog.finished ? 'Stay here' : 'Please wait…'}</button>
      </Sheet>
    );
  }
  return (
    <Sheet title={`${L('stepSlip')} done · ${orders.length} orders`} onClose={onClose}>
      <ul className="dq-list">{orders.map((o) => <li key={o.orderId}><b>{o.orderName}</b><span>{tidyName(o.name) || 'No name'} · {inr(o.total)}</span></li>)}</ul>
      <p className="sd-q">Which service is shipping these {orders.length} orders? <Info>One choice for all of them. The AWB is fetched from that service for each order; for Shiprocket, an order with no AWB gets a courier assigned. An order that still has no AWB stays at the Generate label step with the reason shown.</Info></p>
      <div className="prov-pick" role="group" aria-label="Shipping service">
        {PROVIDERS.map((p) => (
          <button key={p} className={p} style={providerStyle(p)} onClick={() => run(p)}>
            <b>{providerLabel(p)}</b>
            <small>{providerMeta(p).hint}</small>
          </button>
        ))}
      </div>
    </Sheet>
  );
}

// "Select all" and the action for the orders ticked on a step. Shown above the cards.
function SelectBar({ total, count, onAll, onClear, actionLabel, onAction, hint }) {
  if (!total) return null;
  const all = count === total;
  return (
    <div className="dq-selbar" role="group" aria-label="Select several orders">
      <label className="dq-tick"><input type="checkbox" checked={all} ref={(el) => { if (el) el.indeterminate = count > 0 && !all; }} onChange={all ? onClear : onAll} aria-label="Select all orders" /> <b>{count ? `${count} selected` : 'Select all'}</b><span className="muted"> of {total}</span></label>
      <span className="grow" style={{ flex: 1 }} />
      {hint && !count && <small className="muted">{hint}</small>}
      {count > 0 && <button className="btn ghost" onClick={onClear}>Clear</button>}
      <button className="btn good" disabled={!count} title={count ? undefined : 'Tick orders first'} onClick={onAction}>{count ? `${actionLabel} (${count})` : actionLabel}</button>
    </div>
  );
}

// Type (or correct) the AWB and courier of one order at Schedule pickup / Manifest.
function AwbSheet({ order: o, show, onClose, onDone }) {
  const pl = providerLabel(o.dq.provider || 'shipway');
  const [busy, setBusy] = useState(false);
  const save = async (awb, courier) => {
    setBusy(true);
    try { await api.post(`/desk/dispatch/${o.orderId}/awb`, { awb, courier }); notifyDesk(); show(`${o.orderName}: AWB saved.`); onDone(); }
    catch (e) { show(e.message, 'err'); if (e.status === 409 && !/already on order/.test(e.message)) onDone(); } finally { setBusy(false); }
  };
  return (
    <Sheet title={`AWB · ${o.orderName} · ${pl}`} onClose={onClose}>
      <p className="muted">{tidyName(o.name) || 'No name'} · {inr(o.total)} <Info label="Why type it?">Use this when {pl} has no AWB for the order. The AWB and the courier name are needed to create the manifest.</Info></p>
      <AwbForm order={o} pl={pl} initial={{ awb: awbOf(o), courier: awbCourierOf(o) }} busy={busy} onSave={save} />
    </Sheet>
  );
}

// Order packed: usually one tap on the card. This form opens only when an admin switched "photo of the box" on in Settings.
function PackedSheet({ order: o, show, onClose, onDone }) {
  const { L } = useLabels();
  const pl = providerLabel(o.dq.provider || 'shipway');
  const [files, setFiles] = useState([]); const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      const fd = new FormData(); files.forEach((f) => fd.append('photos', f));
      await api.upload(`/desk/dispatch/${o.orderId}/packed`, fd);
      notifyDesk(); show(`${o.orderName} packed. It is now in ${L('stepHandover')}.`); onDone();
    } catch (e) { show(e.message, 'err'); if (e.status === 409) onDone(); } finally { setBusy(false); }
  };
  return (
    <Sheet title={`${L('stepPacked')} · ${o.orderName}`} onClose={onClose}>
      <p className="muted">{tidyName(o.name) || 'No name'} · {inr(o.total)} · <ProviderBadge provider={o.dq.provider || 'shipway'} /></p>
      <div className="awb-box">
        <div><span>AWB number</span><b>{awbOf(o) || '—'}</b></div>
        <div><span>Courier</span><b>{awbCourierOf(o) || '—'}</b></div>
        <div><span>{pl} manifest</span><b>{(o.dq.manifest && o.dq.manifest.id) || '—'}</b></div>
      </div>
      <MultiPhotoField label="Photos of the packed box" files={files} setFiles={setFiles} required max={20} />
      <button className="btn big good" disabled={busy || !files.length} onClick={submit}>{busy ? 'Saving…' : !files.length ? 'Add a photo to save' : `Save: ${L('stepPacked').toLowerCase()}`}</button>
    </Sheet>
  );
}

// Manifest sheet for download: used when the courier service did not give a manifest PDF (Shipway), so there is always something to save.
// Opens in Excel / Google Sheets. A cell that starts with = + @ is prefixed with a quote so a spreadsheet never runs it as a formula.
const csvCell = (v) => { let t = String(v == null ? '' : v); if (/^[=+@]/.test(t)) t = `'${t}`; return `"${t.replace(/"/g, '""')}"`; };
function downloadManifestSheet(g, orders) {
  const rows = [['No.', 'Order', 'AWB', 'Courier'], ...orders.map((o, i) => [i + 1, o.orderName, awbOf(o), awbCourierOf(o) || g.courier || ''])];
  const body = [['Manifest', g.manifestId], ['Service', providerLabel(g.provider)], ['Total orders', orders.length], [], ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob([`\ufeff${body}`], { type: 'text/csv;charset=utf-8' })); // \ufeff: Excel reads the file as UTF-8
  const a = document.createElement('a');
  a.href = url; a.download = `manifest-${String(g.manifestId).replace(/[^\w.-]+/g, '_')}.csv`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Date + delivery partner (courier) filter for Order packed and Order handover. The date is the day the manifest was made / fetched (IST).
// Groups are kept or hidden WHOLE, so a manifest is never packed or handed over half.
const groupDay = (g) => istDay(g.at);
const inRange = (day, from, to) => !(from || to) || (!!day && (!from || day >= from) && (!to || day <= to));
const courierOf = (g) => String(g.courier || '').trim();
const filterGroups = (groups, { from, to, courier }) => groups.filter((x) => { const g = x.g || x; return inRange(groupDay(g), from, to) && (!courier || courierOf(g).toLowerCase() === courier.toLowerCase()); });
// Orders without a manifest (loose) are filtered by the day they came to the step (dq.stepAt) and by their courier, the same as a manifest group.
const filterLoose = (orders, { from, to, courier }) => orders.filter((o) => inRange(istDay(o.dq.stepAt), from, to) && (!courier || String(awbCourierOf(o) || '').trim().toLowerCase() === courier.toLowerCase()));
function GroupFilter({ f, setF, couriers, shown, total, today, label = 'Manifest made' }) {
  const quick = [['Today', today, today], ['Yesterday', shiftDay(today, -1), shiftDay(today, -1)], ['Last 7 days', shiftDay(today, -6), today]];
  const active = f.from || f.to || f.courier;
  return (
    <div className="filters dq-datefilter" role="group" aria-label="Filter by date and delivery partner">
      <span className="muted"><b>{label}:</b></span>
      {quick.map(([l, a, b]) => <button key={l} type="button" className={`btn ghost ${f.from === a && f.to === b ? 'on' : ''}`} aria-pressed={f.from === a && f.to === b} onClick={() => setF({ ...f, from: a, to: b })}>{l}</button>)}
      <label className="muted">From <input type="date" value={f.from} max={f.to || undefined} onChange={(e) => setF({ ...f, from: e.target.value })} /></label>
      <label className="muted">To <input type="date" value={f.to} min={f.from || undefined} onChange={(e) => setF({ ...f, to: e.target.value })} /></label>
      <label className="muted">Delivery partner <select value={f.courier} onChange={(e) => setF({ ...f, courier: e.target.value })} aria-label="Delivery partner"><option value="">All partners</option>{couriers.map((c) => <option key={c} value={c}>{c}</option>)}</select></label>
      {active && <button type="button" className="btn ghost" onClick={() => setF({ from: '', to: '', courier: '' })}>✕ Clear filters</button>}
      {active && <span className="muted">Showing {shown} of {total}</span>}
    </div>
  );
}
const NO_FILTER = { from: '', to: '', courier: '' };
const couriersOf = (groups) => [...new Set(groups.map((x) => courierOf(x.g || x)).filter(Boolean))].sort((a, b) => a.localeCompare(b));

// Order packed, grouped: one card per manifest, ONE DONE packs every order on it and moves them all to Order handover.
// The orders of a manifest start minimised (a manifest can hold dozens): the card shows the total on top, a one-line preview, and Show / Hide orders.
// forceOpen: a search is active, so the matching order is never hidden inside a closed list.
function PackGroup({ g, orders, canAct, busy, onDone, onOpen, forceOpen = false, sel = null }) {
  const { L } = useLabels();
  const [expanded, setExpanded] = useState(false);
  const open = expanded || forceOpen;
  const n = orders.length;
  const listId = `pack-orders-${String(g.provider || '')}-${String(g.manifestId).replace(/[^\w-]+/g, '')}`;
  const preview = orders.slice(0, 3).map((o) => o.orderName).join(', ') + (n > 3 ? ` +${n - 3} more` : '');
  return (
    <article className={`sd-card dispatch dq-card manifest-group dq-pack ${g.provider ? `prov-${g.provider}` : ''}`} style={providerStyle(g.provider)} aria-label={`Manifest ${g.manifestId}, ${providerLabel(g.provider)}, ${n} ${n === 1 ? 'order' : 'orders'}`}>
      <header>
        <label className="sd-id dq-selectlabel">{sel && <input type="checkbox" className="dq-pick" checked={sel.checked} onChange={sel.onToggle} aria-label={`Select manifest ${g.manifestId} to pack`} />}<b>Manifest {g.manifestId}</b><ProviderBadge provider={g.provider} /></label>
        <span className="dq-count" title="Total orders on this manifest"><b>{n}</b>{n === 1 ? 'order' : 'orders'}</span>
      </header>
      {(g.courier || g.byName) && <small className="muted dq-meta">{g.courier}{g.courier && g.byName ? ' · ' : ''}{g.byName ? `${g.provider === 'shiprocket' ? 'Fetched' : 'Created'} by ${g.byName}${g.at ? `, ${fmtWhen(g.at)}` : ''}` : ''}</small>}
      <button type="button" className="dq-toggle" aria-expanded={open} aria-controls={listId} disabled={forceOpen} onClick={() => setExpanded((v) => !v)}>
        <span className="dq-chev" aria-hidden="true">{open ? '▾' : '▸'}</span>
        <span className="dq-toggle-text">{open ? 'Hide orders' : `Show ${n === 1 ? '1 order' : `all ${n} orders`}`}</span>
        {!open && <span className="dq-preview">{preview}</span>}
      </button>
      {open && (
        <ul id={listId} className="dq-list dq-packed-list">
          {orders.map((o) => <li key={o.orderId}><button className="link" onClick={() => onOpen(o.orderId)}>{o.orderName}</button><span>AWB {awbOf(o) || '—'}</span></li>)}
        </ul>
      )}
      <div className="dq-row dq-actions">
        {g.url
          ? <a className="btn ghost dq-dl" href={g.url} target="_blank" rel="noreferrer" download={`manifest-${g.manifestId}.pdf`} title="Download the manifest PDF">⬇ Download manifest</a>
          : <button type="button" className="btn ghost dq-dl" onClick={() => downloadManifestSheet(g, orders)} title={`${providerLabel(g.provider)} did not give a manifest PDF, so this saves a sheet with the manifest number and all ${n} ${n === 1 ? 'order' : 'orders'} and AWBs`}>⬇ Download manifest</button>}
        {canAct && <button className="btn good dq-done" disabled={busy} onClick={() => onDone(g, orders)}>{busy ? 'Saving…' : `${doneLabel('packed', L)} (${n})`}</button>}
      </div>
    </article>
  );
}

// Order packed, grouped: only opens when an admin switched "photo of the box" on in Settings. The photos are kept on every order of the manifest.
function PackedGroupSheet({ group, orders, show, onClose, onDone }) {
  const { L } = useLabels();
  const [files, setFiles] = useState([]); const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      const fd = new FormData(); fd.append('orderIds', JSON.stringify(orders.map((o) => o.orderId))); fd.append('manifestId', group.manifestId); files.forEach((f) => fd.append('photos', f));
      const r = await api.upload('/desk/dispatch/packed-group', fd);
      notifyDesk();
      if (r.failed && r.failed.length) show(`${r.done.length} packed. ${r.failed.length} could not be saved: ${r.failed.map((f) => `#${f.orderId}`).join(', ')}.`, 'err');
      else show(`Manifest ${group.manifestId}: ${r.done.length} ${r.done.length === 1 ? 'order' : 'orders'} packed. Now in ${L('stepHandover')}.`);
      onDone();
    } catch (e) { show(e.message, 'err'); if (e.status === 409) onDone(); } finally { setBusy(false); }
  };
  return (
    <Sheet title={`${L('stepPacked')} · manifest ${group.manifestId}`} onClose={onClose}>
      <p className="muted"><ProviderBadge provider={group.provider} /> {orders.length} {orders.length === 1 ? 'order' : 'orders'}{group.courier ? ` · ${group.courier}` : ''}</p>
      <ul className="dq-list">{orders.map((o) => <li key={o.orderId}><b>{o.orderName}</b><span>AWB {awbOf(o) || '—'}</span></li>)}</ul>
      <MultiPhotoField label="Photos of the packed boxes" files={files} setFiles={setFiles} required max={20} />
      <button className="btn big good" disabled={busy || !files.length} onClick={submit}>{busy ? 'Saving…' : !files.length ? 'Add a photo to save' : `Save: ${orders.length} ${orders.length === 1 ? 'order' : 'orders'} packed`}</button>
    </Sheet>
  );
}

// Order handover: photos of the manifest. One manifest can cover several orders.
function HandoverSheet({ orders: onManifest, manifests = [], conf, show, onClose, onDone }) {
  const { L } = useLabels();
  const [files, setFiles] = useState([]); const [busy, setBusy] = useState(false);
  // Every order starts ticked. Only ticked orders are handed over; the rest stay on their manifest.
  const [chosen, setChosen] = useState(() => new Set(onManifest.map((o) => o.orderId)));
  const orders = useMemo(() => onManifest.filter((o) => chosen.has(o.orderId)), [onManifest, chosen]);
  const toggle = (id) => setChosen((v) => { const next = new Set(v); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const left = onManifest.length - orders.length;
  const courier = useMemo(() => { const c = [...new Set(orders.map((o) => (o.dq.packed && o.dq.packed.courier) || '').filter(Boolean))]; return c.length === 1 ? c[0] : ''; }, [orders]);
  const grouped = manifests.length > 0; // a manifest handover always needs at least one image of it, whatever Settings say. Several images are fine.
  const need = grouped || conf.stages.handover.requirePhoto;
  const submit = async () => {
    if (!orders.length) return;
    if (grouped && !files.length) { show('Add at least one image of the manifest.', 'err'); return; }
    setBusy(true);
    try {
      const fd = new FormData(); fd.append('orderIds', JSON.stringify(orders.map((o) => o.orderId))); fd.append('courier', courier);
      if (manifests.length) { fd.append('manifestIds', JSON.stringify(manifests)); if (manifests.length === 1) fd.append('manifestId', manifests[0]); }
      files.forEach((f) => fd.append('manifests', f));
      const r = await api.upload('/desk/dispatch/handover', fd);
      notifyDesk();
      if (r.failed && r.failed.length) show(`${r.done.length} handed over. ${r.failed.length} could not be saved: ${r.failed.map((f) => `#${f.orderId}`).join(', ')}.`, 'err');
      else show(`${r.done.length === 1 ? orders[0].orderName : `${r.done.length} orders`} handed over. See ${L('tabTransit')}.`);
      onDone();
    } catch (e) { show(e.message, 'err'); if (e.status === 409) onDone(); } finally { setBusy(false); }
  };
  const many = manifests.length > 1;
  return (
    <Sheet title={many ? `Handover · ${manifests.length} manifests` : manifests.length ? `Handover · manifest ${manifests[0]}` : onManifest.length === 1 ? `Handover · ${onManifest[0].orderName}` : `Handover · ${onManifest.length} orders`} onClose={onClose}>
      <p className="muted"><ProviderBadge provider={onManifest[0] && onManifest[0].dq.provider} /></p>
      {grouped && <p className="muted">Upload one or more images of {many ? `the ${manifests.length} manifests (${manifests.join(', ')})` : 'the manifest'}. {many ? 'They hand' : 'It hands'} over the orders ticked below.</p>}
      {onManifest.length > 1 && <label className="dq-tick"><input type="checkbox" checked={!left} ref={(el) => { if (el) el.indeterminate = left > 0 && orders.length > 0; }} onChange={() => setChosen(new Set(left ? onManifest.map((o) => o.orderId) : []))} /> <b>{orders.length} selected</b><span className="muted"> of {onManifest.length}</span></label>}
      <ul className="dq-list">{onManifest.map((o) => <li key={o.orderId}><label className="dq-selectlabel"><input type="checkbox" className="dq-pick" checked={chosen.has(o.orderId)} onChange={() => toggle(o.orderId)} /><b>{o.orderName}</b></label><span>{o.dq.packed ? `AWB ${o.dq.packed.awb}` : ''}</span></li>)}</ul>
      {left > 0 && <p className="muted">{left} {left === 1 ? 'order' : 'orders'} not ticked: {left === 1 ? 'it stays' : 'they stay'} in {L('stepHandover')} for later.</p>}
      <MultiPhotoField label={grouped ? 'Images of the manifest' : 'Photos of the manifest'} files={files} setFiles={setFiles} required={need} max={20} hint="You can add several images (up to 20), for example one per page of a long manifest." />
      <p className="muted">After this the {orders.length === 1 ? 'order moves' : 'orders move'} to {L('tabTransit')}, where {providerLabel((onManifest[0] && onManifest[0].dq.provider) || 'shipway')} tracking is fetched.</p>
      <button className="btn big good" disabled={busy || !orders.length || (need && !files.length)} onClick={submit}>{busy ? 'Saving…' : !orders.length ? 'Tick at least one order' : need && !files.length ? (grouped ? 'Add a manifest image to save' : 'Add a manifest photo to save') : `Save: ${orders.length} handed over to the courier`}</button>
    </Sheet>
  );
}

// Schedule pickup / Manifest: pick a courier, one tap creates the manifest in Shipway for every packed order of that courier.
function ManifestSheet({ provider, couriers, names, preset, show, onClose, onDone }) {
  const pl = providerLabel(provider);
  // Orders ticked on the board come in as `preset`. If they all share one courier, that courier and those orders are chosen already.
  const presetSet = new Set(preset || []);
  const presetCouriers = presetSet.size ? couriers.filter((c) => c.orders.some((o) => presetSet.has(o.orderId))) : [];
  const start = presetCouriers.length === 1 ? presetCouriers[0] : (couriers.length === 1 && !presetSet.size ? couriers[0] : null);
  const [courier, setCourier] = useState(start ? start.courier : '');
  const pick = couriers.find((c) => c.courier === courier);
  const [ticked, setTicked] = useState(() => new Set(!start ? [] : presetSet.size ? start.orders.filter((o) => presetSet.has(o.orderId)).map((o) => o.orderId) : start.orders.map((o) => o.orderId)));
  const [busy, setBusy] = useState(false); const [res, setRes] = useState(null);
  const choose = (c) => { setCourier(c.courier); setTicked(new Set(c.orders.map((o) => o.orderId))); }; // everything starts ticked; untick what is not packed
  const flip = (id) => setTicked((t) => { const n = new Set(t); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const all = pick ? pick.orders.every((o) => ticked.has(o.orderId)) : false;
  const n = pick ? pick.orders.filter((o) => ticked.has(o.orderId)).length : 0;
  const submit = async () => {
    setBusy(true);
    try { const r = await api.post('/desk/dispatch/manifest', { provider, courier, orderIds: pick.orders.filter((o) => ticked.has(o.orderId)).map((o) => o.orderId) }); notifyDesk(); setRes(r); }
    catch (e) { show(e.message, 'err'); if (e.status === 409) onDone(); } finally { setBusy(false); }
  };
  if (res) {
    const bad = [...res.rejected, ...(res.failed || []), ...(res.skipped || [])];
    return (
      <Sheet title={res.manifestId ? `Manifest ${res.manifestId} created` : 'No manifest created'} onClose={onDone}>
        {res.manifestId
          ? <p>{res.created.length} {res.created.length === 1 ? 'order is' : 'orders are'} on {pl} manifest <b>{res.manifestId}</b> ({res.courier}). They are now in Order packed. Pack each box and press Mark packed. After that, hand over this manifest.{res.manifestUrl && <> <a href={res.manifestUrl} target="_blank" rel="noreferrer">Open the manifest PDF</a></>}</p>
          : res.noId
            ? <div className="banner warn"><b>{pl} said: “{res.shipwayMessage}”</b> but it did not send a manifest ID the app can read, so no order was grouped. The manifest may now exist in {pl}, so do not press Schedule pickup / Manifest again for these orders. Send the details below to support.</div>
            : <div className="banner">{pl} did not create a manifest, so no order was grouped.</div>}
        {res.rawReply && <details><summary className="muted">Details for support</summary><pre style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all', fontSize: 12 }}>{res.rawReply}</pre></details>}
        {bad.length > 0 && <>
          <p className="sd-q">{bad.length} {bad.length === 1 ? 'order was' : 'orders were'} left out:</p>
          <ul className="dq-list">{bad.map((r) => <li key={r.orderId}><b>#{r.orderId}</b><span>{r.reason}</span></li>)}</ul>
          <p className="muted">They stay in Schedule pickup / Manifest with this reason on the card. Fix the cause, then create a manifest again.</p>
        </>}
        {res.leftOver > 0 && <p className="muted">{res.leftOver} more {res.leftOver === 1 ? 'order is' : 'orders are'} still waiting (at most 50 go on one manifest at the courier service). Create another manifest for them.</p>}
        <button className="btn big good" onClick={onDone}>Done</button>
      </Sheet>
    );
  }
  return (
    <Sheet title={`Create ${pl} manifest`} onClose={onClose}>
      <p className="muted"><ProviderBadge provider={provider} /> <Info label="How it works">Pick the courier, then tick the orders for this manifest. Unticked orders stay waiting and are not sent to {pl}. {pl} may still refuse some; those are left out and the reason is shown on the card.</Info></p>
      {presetCouriers.length > 1 && <div className="banner warn">The orders you selected are on different couriers. One manifest is made per courier: pick a courier, then tick the orders.</div>}
      {!couriers.length && <div className="banner warn">No {pl} orders with an AWB and a courier name are waiting. Fetch or type the AWB on each card first.</div>}
      <p className="sd-q">Which courier?</p>
      <div className="reasons" role="radiogroup" aria-label="Courier">
        {couriers.map((c) => <button key={c.courier} role="radio" aria-checked={courier === c.courier} className={`reason-opt ${courier === c.courier ? 'on' : ''}`} onClick={() => choose(c)}>{c.courier} · {c.count}</button>)}
      </div>
      {pick && <>
        <p className="sd-q">Which orders go on this manifest? <button className="link" onClick={() => setTicked(all ? new Set() : new Set(pick.orders.map((o) => o.orderId)))}>{all ? 'Untick all' : 'Tick all'}</button></p>
        <ul className="dq-list" aria-label="Orders to put on the manifest">
          {pick.orders.map((o) => (
            <li key={o.orderId}>
              <label style={{ display: 'flex', gap: 10, alignItems: 'center', width: '100%', cursor: 'pointer' }}>
                <input type="checkbox" checked={ticked.has(o.orderId)} onChange={() => flip(o.orderId)} />
                <b>{names[o.orderId] || `#${o.orderId}`}</b><span>AWB {o.awb || '—'}</span>
              </label>
            </li>
          ))}
        </ul>
      </>}
      <button className="btn big good" disabled={busy || !pick || n === 0} onClick={submit}>{busy ? `Asking ${pl}…` : !pick ? 'Pick a courier' : n === 0 ? 'Tick at least one order' : `Schedule pickup / Manifest for ${n} ticked ${n === 1 ? 'order' : 'orders'}`}</button>
    </Sheet>
  );
}

// One group per manifest id. Tick it in STEP 2, then press "Handover selected": one photo covers every order in the group.
function ManifestGroup({ g, canAct, selected, onSelect, onOpen, onHandover, notPacked = 0 }) {
  return (
    <article className={`sd-card dispatch dq-card manifest-group ${selected ? 'selected' : ''} ${g.provider ? `prov-${g.provider}` : ''}`} style={providerStyle(g.provider)} aria-label={`Manifest ${g.manifestId}, ${providerLabel(g.provider)}`}>
      <header>
        <label className="sd-id dq-selectlabel">
          {canAct && <input type="checkbox" className="dq-pick" checked={selected} onChange={() => onSelect(g.manifestId)} aria-label={`Select manifest ${g.manifestId} for handover`} />}
          <b>Manifest {g.manifestId}</b><ProviderBadge provider={g.provider} />
        </label>
        <span className="sd-due wait">{g.orders.length} {g.orders.length === 1 ? 'order' : 'orders'}{g.courier ? ` · ${g.courier}` : ''}</span>
      </header>
      <ul className="dq-list">
        {g.orders.map((o) => <li key={o.orderId}><button className="link" onClick={() => onOpen(o.orderId)}>{o.orderName}</button><span>AWB {(o.dq.packed && o.dq.packed.awb) || '—'}</span></li>)}
      </ul>
      {notPacked > 0 && <small className="muted">{notPacked} more {notPacked === 1 ? 'order' : 'orders'} on this manifest {notPacked === 1 ? 'is' : 'are'} not packed yet (see {`Order packed`}).</small>}
      {g.byName && <small className="muted">Created by {g.byName}{g.at ? `, ${fmtWhen(g.at)}` : ''}</small>}
      {g.url && <small><a href={g.url} target="_blank" rel="noreferrer">Open manifest PDF</a></small>}
      {canAct && onHandover && <div className="dq-row"><button className="btn good dq-done" onClick={() => onHandover(g)}>Handover · upload image(s)</button></div>}
    </article>
  );
}

// ---------------------------------------------------------------- page
// The numbered steps across the top. One step is open at a time. Kept slim: the longer explanation sits behind each step's "i".
function Stepper({ steps, stage, setStage }) {
  return (
    <nav className="dq-steps" aria-label="Dispatch steps">
      {steps.map((st, i) => (
        <React.Fragment key={st.key}>
          <button className={`dq-step ${st.key} ${stage === st.key ? 'on' : ''}`} aria-current={stage === st.key ? 'step' : undefined} title={st.sub} onClick={() => setStage(st.key)}>
            <span className="dq-num">{st.num}</span>
            <span className="dq-steptext"><b>{st.label}</b></span>
            <span className={`sd-count ${st.overdue ? 'hot' : ''}`} title={st.overdue ? `${st.overdue} overdue` : ''}>{st.count}</span>
          </button>
          {i < steps.length - 1 && <span className="dq-arrow" aria-hidden="true">➜</span>}
        </React.Fragment>
      ))}
    </nav>
  );
}

// Which service to look at. Built from the PROVIDERS list, so a new service appears here by itself.
function ProviderTabs({ view, setView, counts }) {
  const total = PROVIDERS.reduce((n, p) => n + (counts[p] || 0), 0);
  return (
    <div className="dq-ptabs" role="group" aria-label="Show which service">
      {[['', 'All services', total], ...PROVIDERS.map((p) => [p, providerLabel(p), counts[p] || 0])].map(([key, label, n]) => (
        <button key={key || 'all'} className={`dq-ptab ${view === key ? 'on' : ''}`} style={key ? providerStyle(key) : undefined} aria-pressed={view === key} onClick={() => setView(key)}>
          {key && <i className="dq-dot" aria-hidden="true" />}{label}<b>{n}</b>
        </button>
      ))}
    </div>
  );
}

// Remember where the person was (which step, which service) so a refresh or coming back from another page lands in the same place.
// Date filter for Generate label: judged on the day the order CAME to this step (dq.stepAt), in Indian time.
const istDay = (d) => (d ? new Date(d).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }) : '');
const shiftDay = (iso, n) => { const t = new Date(`${iso}T00:00:00Z`); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
function SlipDateFilter({ from, to, setFrom, setTo, shown, total, today, label: heading = 'Came on' }) {
  const quick = [['Today', today, today], ['Yesterday', shiftDay(today, -1), shiftDay(today, -1)], ['Last 7 days', shiftDay(today, -6), today]];
  const active = from || to;
  return (
    <div className="filters dq-datefilter" role="group" aria-label="Filter by the day the order came">
      <span className="muted"><b>{heading}:</b></span>
      {quick.map(([label, f, t]) => <button key={label} type="button" className={`btn ghost ${from === f && to === t ? 'on' : ''}`} aria-pressed={from === f && to === t} onClick={() => { setFrom(f); setTo(t); }}>{label}</button>)}
      <label className="muted">From <input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} /></label>
      <label className="muted">To <input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} /></label>
      {active && <button type="button" className="btn ghost" onClick={() => { setFrom(''); setTo(''); }}>✕ Clear dates</button>}
      {active && <span className="muted">Showing {shown} of {total}</span>}
    </div>
  );
}

function usePersisted(key, initial, allowed) {
  const [v, setV] = useState(() => { try { const x = localStorage.getItem(scoped(key)); return x !== null && (!allowed || allowed.includes(x)) ? x : initial; } catch (e) { return initial; } });
  const set = (x) => { setV(x); try { localStorage.setItem(scoped(key), x); } catch (e) { /* private mode: not remembered */ } };
  return [v, set];
}

export default function DispatchBoard() {
  const { user } = useStaff();
  const { L } = useLabels();
  const actor = can(user, 'packing');
  const isAdmin = user.role === 'admin';
  const team = useTeam(); const people = peopleFor(team, 'dispatch');
  const [q, setQ] = useUrlSearch(() => { setWho(''); setView(''); setSlipFrom(''); setSlipTo(''); setManFrom(''); setManTo(''); }); const qd = useDebounced(q);
  const [who, setWho] = useState('');
  const { data, error, loading, reload } = useApi('/desk/dispatch/board', { q: qd, assignee: who });
  useAutoRefresh(reload, 20);
  useEffect(() => { const on = () => reload(); window.addEventListener('desk-refresh', on); return () => window.removeEventListener('desk-refresh', on); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const { now, offset } = useClock(data && data.now);
  const [toast, show] = useToast();
  const [open, setOpen] = useState(null);
  const assign = useAssign({ reload, show });
  const [slipFrom, setSlipFrom] = useState(''); const [slipTo, setSlipTo] = useState('');
  const [manFrom, setManFrom] = useState(''); const [manTo, setManTo] = useState(''); // date filter of Schedule pickup / Manifest (same as Generate label)
  const [stage, setStage] = useState('slip'); // 'slip' | 'manifest' | 'packed' | 'handover'. Always opens on Step 1 (Generate label).
  const [listPref, setListPref] = usePersisted('dq.list', '', ['', 'cards', 'list']); // '' = list view by itself once a step holds 20 or more orders
  const [view, setView] = usePersisted('dq.view', '', ['', ...PROVIDERS]); // '' = every service, or one
  const [slipping, setSlipping] = useState(null); const [typing, setTyping] = useState(null); const [packing, setPacking] = useState(null); const [handing, setHanding] = useState(null); const [handingManifest, setHandingManifest] = useState([]); const [making, setMaking] = useState(null); // making = a service key | null
  const [holding, setHolding] = useState(null); const [resuming, setResuming] = useState(null); const [cancelling, setCancelling] = useState(null);
  const [picked, setPicked] = useState([]); const [selM, setSelM] = useState([]); const [selPack, setSelPack] = useState([]); const [packFilter, setPackFilter] = useState(NO_FILTER); const [handFilter, setHandFilter] = useState(NO_FILTER); const [packingMany, setPackingMany] = useState(false); const [busyId, setBusyId] = useState(null);
  const [selSlip, setSelSlip] = useState([]); const [selMan, setSelMan] = useState([]); const [bulkSlip, setBulkSlip] = useState(false); // orders ticked at Generate label / Schedule pickup / Manifest
  const [packingGroup, setPackingGroup] = useState(null); const [busyGroup, setBusyGroup] = useState(''); const [fetchingManifests, setFetchingManifests] = useState(false);
  const [fetching, setFetching] = useState(() => new Set());
  // Arriving from the top search: open the step that holds the order.
  const [params] = useSearchParams(); const { key: visit } = useLocation(); const jumped = useRef('');
  useEffect(() => {
    const id = Number(params.get('o'));
    if (!id || !data || jumped.current === visit) return;
    const step = Object.keys(data.columns).find((k) => data.columns[k].some((o) => o.orderId === id));
    if (step) { jumped.current = visit; setStage(step); }
  }, [data, visit]); // eslint-disable-line react-hooks/exhaustive-deps
  const [shipFilters, setShipFilters] = useState({}); // the filter of each service's Schedule pickup / Manifest list is independent
  const [checking, setChecking] = useState('');
  const conf = data && data.config;
  const c = data && data.counts;
  const manifestAll = data ? data.columns.manifest : [];
  const packedAll = data ? data.columns.packed : [];
  const handoverAll = data ? data.columns.handover : [];
  const byId = new Map(handoverAll.map((o) => [o.orderId, o]));
  const provOf = (o) => o.dq.provider || 'shipway';
  // Order handover is split per service. Orders without a manifest are "loose" (only old orders); the rest sit in manifest groups.
  const sideOf = (provider) => {
    const side = data && data.handover ? data.handover[provider] : null;
    const loose = side ? side.loose.map((id) => byId.get(id)).filter(Boolean) : [];
    return { provider, side, loose };
  };
  const allLoose = data && data.handover ? PROVIDERS.flatMap((p) => sideOf(p).loose) : [];
  const allGroups = data && data.handover ? PROVIDERS.flatMap((p) => (data.handover[p] && data.handover[p].manifests) || []) : [];
  useEffect(() => { setPicked((p) => p.filter((id) => allLoose.some((o) => o.orderId === id))); setSelM((m) => m.filter((id) => allGroups.some((g) => g.manifestId === id))); setSelPack((m) => m.filter((id) => packedAll.some((o) => o.dq.manifest && o.dq.manifest.id === id))); }, [data]); // eslint-disable-line react-hooks/exhaustive-deps
  // Keep only ticks that still exist (an order that moved on or was cancelled drops out by itself).
  useEffect(() => {
    if (!data) return;
    const slipIds = new Set(data.columns.slip.map((o) => o.orderId)); const manIds = new Set(data.columns.manifest.map((o) => o.orderId));
    setSelSlip((v) => (v.every((id) => slipIds.has(id)) ? v : v.filter((id) => slipIds.has(id))));
    setSelMan((v) => (v.every((id) => manIds.has(id)) ? v : v.filter((id) => manIds.has(id))));
  }, [data]);
  const toggleIn = (setter) => (id) => setter((v) => (v.includes(id) ? v.filter((x) => x !== id) : [...v, id]));
  const pick = (id) => { setSelM([]); setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id])); };
  const selectManifest = (id) => { setPicked([]); setSelM((m) => (m.includes(id) ? m.filter((x) => x !== id) : [...m, id])); };

  // Order packed is one tap: just mark it done. No photo is asked for.
  const packNow = async (o) => {
    setBusyId(o.orderId);
    try { await api.upload(`/desk/dispatch/${o.orderId}/packed`, new FormData()); notifyDesk(); show(`${o.orderName} packed. It is now in ${L('stepHandover')}.`); reload(); }
    catch (e) { show(e.message, 'err'); if (e.status === 409) reload(); } finally { setBusyId(null); }
  };
  // Order packed, grouped by manifest: one DONE packs every order on the manifest. A form opens only when Settings ask for photos of the box.
  const packGroup = async (g, orders) => {
    setBusyGroup(g.manifestId);
    try {
      const fd = new FormData(); fd.append('orderIds', JSON.stringify(orders.map((o) => o.orderId))); fd.append('manifestId', g.manifestId);
      const r = await api.upload('/desk/dispatch/packed-group', fd);
      notifyDesk();
      if (r.failed && r.failed.length) show(`${r.done.length} packed. ${r.failed.length} could not be saved: ${r.failed.map((f) => `#${f.orderId}`).join(', ')}.`, 'err');
      else show(`Manifest ${g.manifestId}: ${r.done.length} ${r.done.length === 1 ? 'order' : 'orders'} packed. Now in ${L('stepHandover')}.`);
      reload();
    } catch (e) { show(e.message, 'err'); if (e.status === 409) reload(); } finally { setBusyGroup(''); }
  };
  // Pack several manifests at once (ticked on the board): one call per manifest, one after the other. A manifest can hold any number of orders.
  const packMany = async (pairs) => {
    setPackingMany(true); let ok = 0; let orders = 0; const bad = [];
    for (const { g, orders: os } of pairs) {
      try { const fd = new FormData(); fd.append('orderIds', JSON.stringify(os.map((o) => o.orderId))); fd.append('manifestId', g.manifestId); const r = await api.upload('/desk/dispatch/packed-group', fd); ok++; orders += r.done.length; if (r.failed && r.failed.length) bad.push(`${g.manifestId} (${r.failed.length} orders)`); }
      catch (e) { bad.push(`${g.manifestId}: ${e.message}`); }
    }
    notifyDesk(); setSelPack([]);
    if (bad.length) show(`${ok} of ${pairs.length} manifests packed (${orders} orders). Not saved: ${bad.join(' | ')}`, 'err');
    else show(`${ok} ${ok === 1 ? 'manifest' : 'manifests'} packed: ${orders} ${orders === 1 ? 'order' : 'orders'} now in ${L('stepHandover')}.`);
    setPackingMany(false); reload();
  };
  // Fetch manifest (Shiprocket): read the manifests made in Shiprocket; their orders appear below, grouped by manifest.
  const fetchManifests = async () => {
    setFetchingManifests(true);
    try {
      const r = await api.post('/desk/dispatch/shiprocket-manifests', {});
      if (r.busy) show('Already fetching. Try again in a moment.');
      else if (r.problems && r.problems.length) show(r.problems.join(' | '), 'err');
      else if (r.found) show(`${r.found} ${r.found === 1 ? 'order' : 'orders'} found on ${r.groups.length} ${r.groups.length === 1 ? 'manifest' : 'manifests'}.${r.missing ? ` ${r.missing} still have no manifest in Shiprocket.` : ''}`);
      else show(r.checked ? `No new manifest in Shiprocket yet (${r.missing} ${r.missing === 1 ? 'order is' : 'orders are'} still waiting for one).` : 'No orders are waiting for a manifest.');
      notifyDesk(); reload();
    } catch (e) { show(e.message, 'err'); } finally { setFetchingManifests(false); }
  };
  const done = async (o, key) => {
    if (key === 'packed') return packNow(o);
    if (key === 'handover') return setHanding([o]);
    setSlipping(o); // the slip is marked done inside the sheet, once a service is chosen
  };
  // Ask one service for the AWB of one order right now.
  const fetchAwb = async (o) => {
    const pl = providerLabel(provOf(o));
    setFetching((s) => new Set(s).add(o.orderId));
    try {
      const r = await api.get(`/desk/dispatch/${o.orderId}/awb`);
      if (r.awb) show(`${o.orderName}: AWB ${r.awb} fetched from ${pl}.`);
      else show(r.configured === false ? `${pl} is not connected on the server. Type the AWB instead.` : `${pl} has no AWB for ${o.orderName} yet. Create the shipment in ${pl} and fetch again, or type the AWB.`, 'err');
      notifyDesk(); reload();
    } catch (e) { show(e.message, 'err'); } finally { setFetching((s) => { const n = new Set(s); n.delete(o.orderId); return n; }); }
  };
  const runCheck = async (provider) => {
    setChecking(provider);
    try {
      const r = await api.post('/desk/dispatch/check', { provider });
      const moved = r.manifests ? r.manifests.moved : 0;
      const a = r.summary ? r.summary.all : { awb_ready: 0, waiting: 0, cancelled: 0, not_found: 0, error: 0 };
      const parts = [`${a.awb_ready} AWB ready`, `${a.waiting} waiting for AWB`, `${a.cancelled} cancelled`, a.not_found ? `${a.not_found} not found` : '', a.error ? `${a.error} could not be checked` : ''].filter(Boolean);
      if (r.problems && r.problems.length) show(`Checked ${r.checked}. ${r.problems.join(' | ')}`, 'err');
      else if (r.notConnected && r.notConnected.length) show(`Checked ${r.checked}: ${parts.join(' · ')}. ${r.notConnected.join(' and ')} is not connected, so ${r.skipped} order${r.skipped === 1 ? ' was' : 's were'} skipped.`, 'err');
      else show(`Checked ${r.checked} orders: ${parts.join(' · ')}.${r.manifests ? ` ${moved} moved to ${L('stepPacked')} (manifest found in Shiprocket).` : ''}`);
      reload();
    } catch (e) { show(e.message, 'err'); } finally { setChecking(''); }
  };
  const switchService = async (o) => {
    const to = otherService(provOf(o));
    if (!to) return;
    if (!window.confirm(`Move ${o.orderName} to ${providerLabel(to)}? Its AWB will then be read from ${providerLabel(to)}.`)) return;
    setBusyId(o.orderId);
    try { await api.post(`/desk/dispatch/${o.orderId}/provider`, { provider: to }); notifyDesk(); show(`${o.orderName} now ships through ${providerLabel(to)}.`); reload(); }
    catch (e) { show(e.message, 'err'); if (e.status === 409) reload(); } finally { setBusyId(null); }
  };
  const finish = (setter) => () => { setter(null); setHandingManifest([]); setPicked([]); setSelM([]); setSelPack([]); setSelSlip([]); setSelMan([]); reload(); };
  const held = data ? data.hold || [] : [];
  useEffect(() => { if (data) window.dispatchEvent(new CustomEvent('desk-hold-count', { detail: held.length })); }, [data]); // eslint-disable-line react-hooks/exhaustive-deps

  const slipAll = data ? data.columns.slip : [];
  const slipList = slipAll.filter((o) => { const d = istDay(o.dq.stepAt); return !(slipFrom || slipTo) || (d && (!slipFrom || d >= slipFrom) && (!slipTo || d <= slipTo)); });
  useEffect(() => { setSelSlip((v) => v.filter((id) => slipList.some((o) => o.orderId === id))); }, [slipFrom, slipTo]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setSelMan((v) => v.filter((id) => { const o = manifestAll.find((x) => x.orderId === id); return o && inRange(istDay(o.dq.stepAt), manFrom, manTo); })); }, [manFrom, manTo]); // eslint-disable-line react-hooks/exhaustive-deps
  const lateN = (arr) => arr.filter((o) => o.dq.dueAt && new Date(o.dq.dueAt).getTime() < now + offset).length;
  const assignFor = (key) => (data.assign.modes[key] !== 'off' ? { mode: data.assign.modes[key], isAdmin, me: user.id, people, onAssign: assign } : null);
  const stageN = () => (stage === 'slip' ? slipAll.length : (stage === 'manifest' ? manifestAll : stage === 'packed' ? packedAll : handoverAll).length);
  const asList = stageN() >= 20 ? listPref !== 'cards' : listPref === 'list';
  const cardFor = (o, col, extra) => React.createElement(asList ? ListRow : Card, { key: o.orderId, o, col, title: L(col.label), assign: assignFor(col.key), now, offset, canAct: actor, busy: busyId === o.orderId, fetching: fetching.has(o.orderId), onDone: done, onHold: setHolding, onCancel: setCancelling, onSwitch: switchService, onFetch: fetchAwb, onType: setTyping, onOpen: setOpen, ...extra });
  const cardForOld = (o, col, extra) => <Card key={o.orderId} o={o} col={col} title={L(col.label)} assign={assignFor(col.key)} now={now} offset={offset} canAct={actor} busy={busyId === o.orderId} fetching={fetching.has(o.orderId)} onDone={done} onHold={setHolding} onCancel={setCancelling} onSwitch={switchService} onFetch={fetchAwb} onType={setTyping} onOpen={setOpen} {...extra} />;

  // Title, count, and one little "i" holding what to do, the deadline rule and who gets the orders. (For admins: the workload of the open step.)
  const stageHead = (col, { count, overdue, hint, workItems }) => (
    <div className="dq-stagehead compact">
      <div className="dq-title"><h2>Step {col.num} · {L(col.label)}</h2><span className={`sd-count ${overdue ? 'hot' : ''}`} title={overdue ? `${overdue} overdue` : ''}>{count}</span>
        <Info label={`About ${L(col.label)}`}>
          <span><b>What to do:</b> {hint}</span>
          <span><b>Deadline:</b> {whenLabel(conf.stages[col.key])}</span>
          {data.assign.modes[col.key] !== 'off' && <span><b>Orders:</b> {data.assign.modes[col.key] === 'auto' ? 'shared out automatically' : 'assigned by an admin'}</span>}
        </Info>
        {stageN() >= 20 && <span className="sd-seg dq-viewtoggle" role="group" aria-label="Layout"><button type="button" className={!asList ? 'on' : ''} onClick={() => setListPref('cards')}>Cards</button><button type="button" className={asList ? 'on' : ''} onClick={() => setListPref('list')}>List</button></span>}
        {isAdmin && <Link className="dq-gear" to="/orders/shopify-desk/settings#dispatch" title={`${L(col.label)} settings`} aria-label={`${L(col.label)} settings`}>⚙</Link>}</div>
      {data.assign.modes[col.key] !== 'off' && isAdmin && <Workload items={workItems} />}
    </div>
  );
  const notConnected = (side, pl) => side && !side.configured && <span className="dq-off" title={`${pl} login is not set on the server`}>not connected</span>;

  // STEP 2, one service: the orders waiting for a manifest, with the AWB filter, "Fetch all", and the Schedule pickup / Manifest button.
  const renderManifest = (pv) => {
    const pl = providerLabel(pv);
    const all = manifestAll.filter((o) => provOf(o) === pv);
    const filt = shipFilters[pv] || '';
    const byAwb = filt ? all.filter((o) => awbGroup(o) === filt) : all;
    const list = byAwb.filter((o) => inRange(istDay(o.dq.stepAt), manFrom, manTo)); // the day the order CAME to this step, like Generate label
    const dated = !!(manFrom || manTo);
    const ready = all.filter((o) => awbGroup(o) === 'ready').length;
    const side = data.handover ? data.handover[pv] : null;
    const couriers = (side && side.couriers) || [];
    const fromShiprocket = pv === 'shiprocket'; // Shiprocket manifests are created in Shiprocket and only read here
    const canMake = !fromShiprocket && actor && couriers.length > 0;
    const eligible = list.filter((o) => awbOf(o) && awbCourierOf(o)); // only an order with an AWB and a courier name can go on a manifest
    const mineSel = selMan.filter((id) => eligible.some((o) => o.orderId === id));
    return (
      <section key={pv} className="dq-pboard" style={providerStyle(pv)} aria-label={`${pl} orders waiting for a manifest`}>
        <div className="dq-pboard-head">
          <h3><i className="dq-dot" aria-hidden="true" />{pl}</h3>
          <span className="muted">{all.length} {all.length === 1 ? 'order' : 'orders'} · {ready} with AWB</span>
          {notConnected(side, pl)}
          <span className="grow" style={{ flex: 1 }} />
          {fromShiprocket && <span className="muted">Create the manifest in Shiprocket. It appears in {L('stepPacked')} by itself.</span>}
          {!fromShiprocket && actor && <button className="btn good" disabled={!canMake} onClick={() => setMaking(pv)} title={canMake ? '' : 'An order needs an AWB and a courier name first'}>Create {pl} manifest{canMake ? ` (${couriers.reduce((n, x) => n + x.count, 0)})` : ''}</button>}
        </div>
        {all.length > 0 && <PackedBar pl={pl} items={all} filter={filt} setFilter={(v) => setShipFilters((f) => ({ ...f, [pv]: v }))} onCheck={() => runCheck(pv)} checking={checking === pv} canCheck={actor} />}
        {list.length === 0
          ? <Empty title={dated ? 'No orders came in this date range' : filt ? 'No orders in this filter' : `No ${pl} orders here`}>{dated ? 'Change the dates above, or press “Clear dates”.' : filt ? 'Pick another filter above, or press “All”.' : q ? 'No orders match this search.' : `Orders whose slip was marked ${pl} appear here.`}</Empty>
          : <>
            {actor && !fromShiprocket && <SelectBar total={eligible.length} count={mineSel.length} onAll={() => setSelMan((v) => [...new Set([...v, ...eligible.map((o) => o.orderId)])])} onClear={() => setSelMan((v) => v.filter((id) => !eligible.some((o) => o.orderId === id)))} actionLabel={`Create ${pl} manifest`} onAction={() => setMaking(pv)} hint="Tick the orders for one manifest. Orders still without an AWB cannot be ticked." />}
            <div className={`dq-grid ${asList ? 'as-list' : ''}`}>{list.map((o) => cardFor(o, COLS[1], { noDone: true, ...(actor && !fromShiprocket && awbOf(o) && awbCourierOf(o) ? { sel: { checked: selMan.includes(o.orderId), onToggle: () => toggleIn(setSelMan)(o.orderId) } } : {}) }))}</div>
          </>}
      </section>
    );
  };

  // STEP 3, one service: the boxes to pack, grouped by manifest. Fetch manifest (Shiprocket) reads the manifests; ONE DONE packs a whole manifest.
  const renderPacked = (pv) => {
    const pl = providerLabel(pv);
    const all = packedAll.filter((o) => provOf(o) === pv);
    const side = data.handover ? data.handover[pv] : null;
    const byOrder = new Map(all.map((o) => [o.orderId, o]));
    const groups = ((side && side.packedGroups) || []).map((g) => ({ g, orders: g.orders.map((id) => byOrder.get(id)).filter(Boolean) })).filter((x) => x.orders.length);
    const loose = ((side && side.packedLoose) || []).map((id) => byOrder.get(id)).filter(Boolean);
    const shownGroups = filterGroups(groups, packFilter);
    const shownLoose = filterLoose(loose, packFilter);
    const tickable = shownGroups.filter((x) => actor);
    const mineSel = tickable.filter((x) => selPack.includes(x.g.manifestId));
    const selOrders = mineSel.reduce((n, x) => n + x.orders.length, 0);
    const allSel = tickable.length > 0 && mineSel.length === tickable.length;
    const toggleSel = (id) => setSelPack((v) => (v.includes(id) ? v.filter((x) => x !== id) : [...v, id]));
    return (
      <section key={pv} className="dq-pboard" style={providerStyle(pv)} aria-label={`${pl} orders to pack`}>
        <div className="dq-pboard-head">
          <h3><i className="dq-dot" aria-hidden="true" />{pl}</h3>
          <span className="muted">{groups.length} {groups.length === 1 ? 'manifest' : 'manifests'} · {all.length} {all.length === 1 ? 'order' : 'orders'} to pack</span>
          {notConnected(side, pl)}
          <span className="grow" style={{ flex: 1 }} />
          {pv === 'shiprocket' && actor && <button className="btn good" disabled={fetchingManifests} onClick={fetchManifests}>{fetchingManifests ? 'Fetching…' : '↻ Fetch manifest'}</button>}
        </div>
        {(groups.length > 0 || loose.length > 0) && <GroupFilter f={packFilter} setF={setPackFilter} couriers={couriersOf(groups)} shown={shownGroups.length + shownLoose.length} total={groups.length + loose.length} today={istDay(new Date(now + offset))} />}
        {actor && tickable.length > 0 && <SelectBar total={tickable.length} count={mineSel.length} onAll={() => setSelPack((v) => [...new Set([...v, ...tickable.map((x) => x.g.manifestId)])])} onClear={() => setSelPack((v) => v.filter((id) => !tickable.some((x) => x.g.manifestId === id)))} actionLabel={packingMany ? 'Packing…' : `Pack selected${mineSel.length ? ` · ${selOrders} ${selOrders === 1 ? 'order' : 'orders'}` : ''}`} onAction={() => { if (!packingMany) packMany(mineSel); }} hint="Tick the manifests (use the date and delivery partner filters above), then pack them all at once." />}
        {all.length === 0
          ? <Empty title={`No ${pl} orders to pack`}>{q ? 'No orders match this search.' : pv === 'shiprocket' ? 'Create the manifest in Shiprocket, then press Fetch manifest. Its orders appear here, grouped by manifest.' : `Orders appear here once their ${pl} manifest is created.`}</Empty>
          : <>
            {(groups.length > 0 || loose.length > 0) && shownGroups.length === 0 && shownLoose.length === 0 && <Empty title="Nothing in this filter">Change the dates or the delivery partner above, or press “Clear filters”.</Empty>}
            {shownGroups.length > 0 && <div className="dq-grid">{shownGroups.map(({ g, orders }) => <PackGroup key={g.manifestId} g={g} orders={orders} canAct={actor} busy={busyGroup === g.manifestId || packingMany} onDone={packGroup} onOpen={setOpen} forceOpen={!!q} sel={actor ? { checked: selPack.includes(g.manifestId), onToggle: () => toggleSel(g.manifestId) } : null} />)}</div>}
            {shownLoose.length > 0 && <div className={`dq-grid ${asList ? 'as-list' : ''}`}>{shownLoose.map((o) => cardFor(o, COLS[2]))}</div>}
          </>}
      </section>
    );
  };

  // STEP 4, one service: select the manifest the courier is taking and hand it over with 1 photo.
  const renderHandover = (pv) => {
    const pl = providerLabel(pv);
    const { side, loose: looseAll } = sideOf(pv);
    const loose = filterLoose(looseAll, handFilter); // loose = the orders without a manifest that pass the date / partner filter
    const groups = side ? side.manifests || [] : [];
    const count = side ? side.count : handoverAll.filter((o) => provOf(o) === pv).length;
    const mine = picked.filter((id) => loose.some((o) => o.orderId === id));
    const allPicked = loose.length > 0 && mine.length === loose.length;
    const shownGroups = filterGroups(groups, handFilter);
    const selGroups = shownGroups.filter((g) => selM.includes(g.manifestId)); // only what is ticked AND still visible under the filter
    const n = selGroups.length ? selGroups.reduce((t, g) => t + g.orders.length, 0) : mine.length;
    const handNow = () => { if (selGroups.length) { setHandingManifest(selGroups.map((g) => g.manifestId)); setHanding(selGroups.flatMap((g) => g.orders)); } else setHanding(loose.filter((o) => mine.includes(o.orderId))); };
    const allTicked = shownGroups.length > 0 && selGroups.length === shownGroups.length;
    const stillPacking = (g) => packedAll.filter((o) => o.dq.manifest && o.dq.manifest.id === g.manifestId).length;
    return (
      <section key={pv} className="dq-pboard" style={providerStyle(pv)} aria-label={`${pl} handover`}>
        <div className="dq-pboard-head">
          <h3><i className="dq-dot" aria-hidden="true" />{pl}</h3>
          <span className="muted">{groups.length} {groups.length === 1 ? 'manifest' : 'manifests'} · {count} packed {count === 1 ? 'order' : 'orders'}</span>
          {notConnected(side, pl)}
          <span className="grow" style={{ flex: 1 }} />
          {actor && <button className="btn good" disabled={!n} onClick={handNow}>{n ? `Handover selected (${selGroups.length ? `${selGroups.length} ${selGroups.length === 1 ? 'manifest' : 'manifests'} · ` : ''}${n} ${n === 1 ? 'order' : 'orders'})` : 'Handover selected'}</button>}
        </div>
        {(groups.length > 0 || looseAll.length > 0) && <GroupFilter f={handFilter} setF={setHandFilter} couriers={couriersOf(groups)} shown={shownGroups.length + loose.length} total={groups.length + looseAll.length} today={istDay(new Date(now + offset))} label="Packed on" />}
        {actor && shownGroups.length > 0 && <SelectBar total={shownGroups.length} count={selGroups.length} onAll={() => { setPicked([]); setSelM((v) => [...new Set([...v, ...shownGroups.map((g) => g.manifestId)])]); }} onClear={() => setSelM((v) => v.filter((id) => !shownGroups.some((g) => g.manifestId === id)))} actionLabel="Handover selected" onAction={handNow} hint="Tick the manifests the courier is taking (filter by date or delivery partner first), then upload the manifest image(s)." />}
        {groups.length === 0 && looseAll.length === 0
          ? <Empty title="Nothing to hand over">{q ? 'No orders match this search.' : `Packed ${pl} orders wait here, grouped by manifest, for the courier.`}</Empty>
          : (groups.length > 0 || looseAll.length > 0) && (shownGroups.length === 0 && loose.length === 0
            ? <Empty title="Nothing in this filter">Change the dates or the delivery partner above, or press “Clear filters”.</Empty>
            : <div className="dq-grid">{shownGroups.map((g) => <ManifestGroup key={g.manifestId} g={g} canAct={actor} selected={selM.includes(g.manifestId)} onSelect={selectManifest} onOpen={setOpen} onHandover={(x) => { setHandingManifest([x.manifestId]); setHanding(x.orders); }} notPacked={stillPacking(g)} />)}</div>)}
        {actor && loose.length > 0 && (
          <details className="dq-direct">
            <summary>Orders without a manifest ({loose.length})</summary>
            <p className="muted">Older orders that reached handover before manifests came first. Tick them, then press Handover selected.</p>
            <button className="btn ghost" onClick={() => { setSelM([]); setPicked(allPicked ? picked.filter((id) => !loose.some((o) => o.orderId === id)) : [...new Set([...picked, ...loose.map((o) => o.orderId)])]); }}>{allPicked ? 'Clear' : 'Select all'}</button>
            <ul className="dq-list">{loose.map((o) => <li key={o.orderId}><label className="dq-tick"><input type="checkbox" checked={picked.includes(o.orderId)} onChange={() => pick(o.orderId)} aria-label={`Select ${o.orderName} for handover`} /><b>{o.orderName}</b></label><span>AWB {(o.dq.packed && o.dq.packed.awb) || '—'}</span></li>)}</ul>
          </details>
        )}
      </section>
    );
  };

  const steps = data ? [
    { ...COLS[0], label: L(COLS[0].label), count: data.columns.slip.length, overdue: lateN(data.columns.slip) },
    { ...COLS[1], label: L(COLS[1].label), count: manifestAll.length, overdue: lateN(manifestAll) },
    { ...COLS[2], label: L(COLS[2].label), count: packedAll.length, overdue: lateN(packedAll) },
    { ...COLS[3], label: L(COLS[3].label), count: handoverAll.length, overdue: lateN(handoverAll) },
  ] : [];
  const countsOf = (arr) => Object.fromEntries(PROVIDERS.map((p) => [p, arr.filter((o) => provOf(o) === p).length]));
  const shownProviders = PROVIDERS.filter((pv) => !view || view === pv);
  const stageList = { manifest: manifestAll, packed: packedAll, handover: handoverAll };

  return (
    <section>
      {data && <Stepper steps={steps} stage={stage} setStage={setStage} />}
      <div className="filters"><input type="search" placeholder="Search order number, name or phone" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search" /><span className="grow" />
        <WhoFilter value={who} onChange={setWho} people={isAdmin ? people : []} show={!!data && (Object.values(data.assign.modes).some((m) => m !== 'off') || !!who)} />
        {data && held.length > 0 && <Link className="muted" to="/orders/shopify-desk/hold">{held.length} on hold →</Link>}{data && <span className="muted">{data.shown} {data.shown === 1 ? 'order' : 'orders'}{c && c.overdue ? ` · ${c.overdue} overdue` : ''}{data.collectTotal ? ` · ${inr(data.collectTotal)} to collect on delivery` : ''}</span>}</div>
      <Loading error={error} loading={loading && !data}>
        {data && stage === 'slip' && (
          <div className="dq-stage slip">
            {stageHead(COLS[0], { count: data.columns.slip.length, overdue: c.overdueBy.slip, hint: COLS[0].hint(L), workItems: data.columns.slip })}
            <SlipDateFilter from={slipFrom} to={slipTo} setFrom={setSlipFrom} setTo={setSlipTo} shown={slipList.length} total={slipAll.length} today={istDay(new Date(now + offset))} />
            {slipList.length === 0
              ? <Empty title={slipFrom || slipTo ? 'No orders came in this date range' : 'Nothing here'}>{slipFrom || slipTo ? 'Change the dates above, or press “Clear dates”.' : q ? 'No orders match this search.' : 'Confirmed orders appear here the moment someone taps Confirmed.'}</Empty>
              : <>
                {actor && <SelectBar total={slipList.length} count={selSlip.length} onAll={() => setSelSlip(slipList.map((o) => o.orderId))} onClear={() => setSelSlip([])} actionLabel="Mark slip done" onAction={() => setBulkSlip(true)} hint="Tick several orders to choose the service once for all of them." />}
                <div className={`dq-grid ${asList ? 'as-list' : ''}`}>{slipList.map((o) => cardFor(o, COLS[0], actor ? { sel: { checked: selSlip.includes(o.orderId), onToggle: () => toggleIn(setSelSlip)(o.orderId) } } : {}))}</div>
              </>}
          </div>
        )}
        {data && stage !== 'slip' && (
          <div className={`dq-stage ${stage}`}>
            {(() => {
              const col = COLS.find((x) => x.key === stage); const items = stageList[stage];
              return stageHead(col, { count: items.length, overdue: lateN(items), hint: col.hint(L, view ? providerLabel(view) : ''), workItems: items });
            })()}
            <div className="dq-filterbar">
              <ProviderTabs view={view} setView={setView} counts={countsOf(stageList[stage])} />
              {stage === 'manifest' && manifestAll.length > 0 && (() => { const base = manifestAll.filter((o) => !view || provOf(o) === view); return <SlipDateFilter label="Came on" from={manFrom} to={manTo} setFrom={setManFrom} setTo={setManTo} shown={base.filter((o) => inRange(istDay(o.dq.stepAt), manFrom, manTo)).length} total={base.length} today={istDay(new Date(now + offset))} />; })()}
            </div>
            <div className="dq-boards">{shownProviders.map(stage === 'manifest' ? renderManifest : stage === 'packed' ? renderPacked : renderHandover)}</div>
          </div>
        )}
      </Loading>
      {holding && <HoldSheet order={holding} show={show} onClose={() => setHolding(null)} onDone={finish(setHolding)} />}
      {resuming && <ResumeSheet order={resuming} show={show} onClose={() => setResuming(null)} onDone={finish(setResuming)} />}
      {cancelling && <CancelSheet order={cancelling} reasons={(data && data.cancelReasons) || []} show={show} onClose={() => setCancelling(null)} onDone={finish(setCancelling)} />}
      {slipping && <ProviderSheet order={slipping} show={show} onClose={() => setSlipping(null)} onDone={finish(setSlipping)} onGoNext={() => { setStage('manifest'); setView(''); finish(setSlipping)(); }} />}
      {bulkSlip && <BulkSlipSheet orders={data.columns.slip.filter((o) => selSlip.includes(o.orderId))} onClose={() => setBulkSlip(false)} onDone={() => { setBulkSlip(false); finish(() => {})(); }} onGoNext={() => { setStage('manifest'); setView(''); setBulkSlip(false); finish(() => {})(); }} />}
      {typing && <AwbSheet order={typing} show={show} onClose={() => setTyping(null)} onDone={finish(setTyping)} />}
      {packingGroup && <PackedGroupSheet group={packingGroup.group} orders={packingGroup.orders} show={show} onClose={() => setPackingGroup(null)} onDone={finish(setPackingGroup)} />}
      {packing && <PackedSheet order={packing} show={show} onClose={() => setPacking(null)} onDone={finish(setPacking)} />}
      {making && <ManifestSheet provider={making} preset={selMan} couriers={(data.handover && data.handover[making] && data.handover[making].couriers) || []} names={Object.fromEntries(manifestAll.map((o) => [o.orderId, o.orderName]))} show={show} onClose={() => setMaking(null)} onDone={() => { setMaking(null); setSelMan([]); reload(); }} />}
      {handing && <HandoverSheet orders={handing} manifests={handingManifest} conf={conf} show={show} onClose={() => { setHanding(null); setHandingManifest([]); }} onDone={finish(setHanding)} />}
      {open && <OrderDrawer orderId={open} onClose={() => setOpen(null)} />}
      {toast}
    </section>
  );
}
