import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { tidyName } from './deskKit.jsx';
import { useLocation, useSearchParams } from 'react-router-dom';
import { api, deskProofUrl, deskShotUrl, useApi } from '../../api.js';
import { Sheet, useToast } from '../../deskUi.jsx';
import { can, useStaff } from '../../staff.jsx';
import { compressPhoto, duration, fmtWhen, hasRole, isAdmin, shortSpan, useAutoRefresh, useNow, useServerOffset } from '../../flowUi.js';
import { inr } from '../../format.js';
import LABEL_FALLBACK from '../../labelDefaults.json';
import { SkeletonRows } from './deskKit.jsx';
import { AssigneeChip, Avatar, MoreMenu, initials, itemsShort, personLabel } from './deskKit.jsx';
import { BulkBar } from './deskBars.jsx';

export const notifyDesk = () => window.dispatchEvent(new Event('desk-changed'));

// ---------------------------------------------------------------- names an admin can change (Settings, Names & labels)
// L('tabConfirm') gives the current name; fu('FU1') turns the fixed follow-up name the server stores into whatever the team calls it now.
const FU_KEY = { FU1: 'fu1', FU2: 'fu2', FU3: 'fu3', 'Day 1': 'day1', 'Day 2': 'day2', 'Day 3': 'day3' };
const LabelsCtx = createContext({ L: (k) => LABEL_FALLBACK[k] || k, fu: (c) => c, conf: null, reload: () => {} });
export function LabelsProvider({ children }) {
  const { data, reload } = useApi('/desk/config');
  useEffect(() => { window.addEventListener('desk-config-changed', reload); return () => window.removeEventListener('desk-config-changed', reload); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const value = useMemo(() => {
    const names = { ...LABEL_FALLBACK, ...((data && data.labelDefaults) || {}), ...((data && data.labels) || {}) };
    const L = (k) => names[k] || k;
    return { L, fu: (c) => (FU_KEY[c] ? L(FU_KEY[c]) : c), conf: data || null, reload };
  }, [data]); // eslint-disable-line react-hooks/exhaustive-deps
  return <LabelsCtx.Provider value={value}>{children}</LabelsCtx.Provider>;
}
export const useLabels = () => useContext(LabelsCtx);

export { Info } from './deskKit.jsx';

// Live counts for the tab bar and the sidebar badge. Refreshes every 30 s and right after any action.
export function useDeskCounts() {
  const [counts, setCounts] = useState(null);
  const load = useCallback(() => api.get('/desk/counts').then(setCounts, () => {}), []);
  useEffect(() => {
    load();
    const t = setInterval(() => { if (!document.hidden) load(); }, 30000);
    window.addEventListener('desk-changed', load);
    return () => { clearInterval(t); window.removeEventListener('desk-changed', load); };
  }, [load]);
  return counts;
}

export const useDeskConfig = () => useLabels().conf;

// The people an admin can give a column's orders to: confirmation team for the call columns, packing team for the dispatch columns (admins can do both).
export const useTeam = () => { const { data } = useApi('/desk/team'); return (data && data.team) || []; };
export const peopleFor = (team, kind) => team.filter((p) => isAdmin(p) || hasRole(p, kind === 'dispatch' ? 'packing' : 'confirmation'));

// ---------------------------------------------------------------- small pieces
export const STAGE_NAME = { confirm: 'Confirm queue', pending: 'Pending', dispatch: 'To dispatch', dispatched: 'Dispatched', cancelled: 'Cancelled', none: 'Not in queue' };
const STAGE_KEY = { confirm: 'stageConfirm', pending: 'stagePending', partialq: 'stagePartialq', refundq: 'stageRefundq', dispatch: 'stageDispatch', dispatched: 'stageDispatched', cancelled: 'stageCancelled', none: 'stageNone' };
export function StageTag({ stage, children }) { const { L } = useLabels(); return <span className={`sd-tag ${stage}`}>{children || (STAGE_KEY[stage] ? L(STAGE_KEY[stage]) : stage)}</span>; }
export const PayTag = ({ o, pay = true, risk = true }) => {
  const { L } = useLabels();
  const paid = /^paid$/i.test(o.financialStatus || '');
  const high = o.rtoRisk && o.rtoRisk.level === 'high'; // Shiprocket's RTO risk. Low is the normal case and medium is not shown, so only High gets a tag.
  return (
    <>
      {pay && <span className={`sd-pay ${paid ? 'paid' : 'cod'}`}>{paid ? L('payPrepaid') : L('payCod')}</span>}
      {risk && high && <span className="sd-pay rto-high" title="RTO risk from Shiprocket">High RTO risk</span>}
    </>
  );
};

// The six calls an order can get, as a ladder: FU1 FU2 FU3, then Day 1 Day 2 Day 3 in Pending. A cancelled-by-silence order ends past the last rung.
const RUNGS = ['FU1', 'FU2', 'FU3', 'Day 1', 'Day 2', 'Day 3'];
export function Ladder({ stage, fuNo, dnpCount = 0 }) {
  const { fu } = useLabels();
  const at = stage === 'confirm' ? fuNo - 1 : stage === 'pending' ? 2 + fuNo : -1;
  return (
    <ol className="sd-ladder" aria-label={at >= 0 ? `Follow-up ${fu(RUNGS[at])} of 6. ${dnpCount} unanswered so far.` : 'Follow-up progress'}>
      {RUNGS.map((r, i) => (
        <li key={r} className={`${i < at ? 'done' : i === at ? 'now' : ''} ${i >= 3 ? 'day' : ''} ${i === 3 ? 'gap' : ''}`}><i />{fu(r)}</li>
      ))}
    </ol>
  );
}

// "Due in 1h 20m" / "Due now" / "Overdue 3h 05m". Overdue starts 2 h after due for FU calls, 6 h for pending days.
export function DueChip({ o, now, offset, urgentOnly = false }) {
  if (!o.dueAt) return null;
  const ms = new Date(o.dueAt).getTime() - (now + offset);
  const late = o.stage === 'pending' ? 6 : 2;
  if (urgentOnly && ms > 2 * 3600 * 1000) return null; // "Due in 13 hr" on every card is noise: show the chip only inside the last 2 hours, or once it is overdue
  if (ms > 0 && ms < 60000) return <span className="sd-due now" title={`Opens ${fmtWhen(o.dueAt)}`}>Due now</span>;
  if (ms > 0) return <span className="sd-due wait" title={`Opens ${fmtWhen(o.dueAt)}`}>Due in {shortSpan(ms)}</span>;
  if (-ms > late * 3600 * 1000) return <span className="sd-due late" title={`Was due ${fmtWhen(o.dueAt)}`}>Overdue {shortSpan(-ms)}</span>;
  // Just became due (under a minute): "Due now". After that it counts up: "Due 2 min ago", "Due 1 hr ago".
  return <span className="sd-due now" title={`Was due ${fmtWhen(o.dueAt)} (${shortSpan(-ms)} ago)`}>Due now</span>;
}

export function useClock(serverNow) { return { now: useNow(1000), offset: useServerOffset(serverNow) }; }

// +919876543210 -> +91 98765 43210
export const fmtPhone = (p) => (p && /^\+91\d{10}$/.test(p) ? `+91 ${p.slice(3, 8)} ${p.slice(8)}` : p || '');
// The courier's own wording ("Rto In Intransit", "In Transit-enroute") shortened to the fixed set of 8 status names the app groups by.
// A cancelled or cancellation-requested shipment keeps its own words: that is a problem the team has to read, and the full text stays in the hover.
const COURIER_GROUP = { delivered: 'Delivered', transit: 'In transit', ndr: 'Undelivered / NDR', rto: 'RTO', cancelled: 'Cancelled', lost: 'Lost', reverse: 'Reverse', other: 'Other' };
export const courierProblem = (sw) => !!sw && /cancel/i.test(sw.status || '');
export const courierLabel = (sw) => { if (!sw) return ''; if (courierProblem(sw)) return sw.status; return COURIER_GROUP[sw.group] || 'Other'; };
// Whole calendar days (India time) since a moment: an order handed over yesterday evening is 1 day, not 0.
export const istDaysSince = (at, nowMs = Date.now()) => { if (!at) return null; const k = (d) => new Date(d).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }); const a = Date.parse(k(at)); const b = Date.parse(k(nowMs)); return Number.isFinite(a) && Number.isFinite(b) ? Math.max(0, Math.round((b - a) / 864e5)) : null; };
export const nice = (t) => String(t || '').toLowerCase().replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());

export function Money({ v }) { return v == null ? '—' : inr(v); }

export function Empty({ title, children }) {
  return <div className="sd-empty"><b>{title}</b>{children && <p>{children}</p>}</div>;
}

export function ShotImg({ id, alt = 'Payment screenshot', onOpen }) {
  const [src, setSrc] = useState(null); const [err, setErr] = useState(false);
  useEffect(() => { let live = true; deskShotUrl(id).then((u) => live && setSrc(u), () => live && setErr(true)); return () => { live = false; }; }, [id]);
  if (err) return <span className="muted">Screenshot could not be loaded</span>;
  if (!src) return <span className="muted">Loading screenshot…</span>;
  return <button className="sd-shot" onClick={() => onOpen ? onOpen(src) : window.open(src, '_blank', 'noopener')} aria-label="Open payment screenshot"><img src={src} alt={alt} loading="lazy" /></button>;
}
// A dispatch queue photo (package or manifest). Tap to enlarge.
export function ProofImg({ id, alt = 'Photo', onOpen }) {
  const [src, setSrc] = useState(null); const [err, setErr] = useState(false);
  useEffect(() => { let live = true; deskProofUrl(id).then((u) => live && setSrc(u), () => live && setErr(true)); return () => { live = false; }; }, [id]);
  if (err) return <span className="muted">Photo could not be loaded</span>;
  if (!src) return <span className="muted">Loading photo…</span>;
  return <button className="sd-shot" onClick={() => onOpen ? onOpen(src, alt) : window.open(src, '_blank', 'noopener')} aria-label={`Open ${alt.toLowerCase()}`}><img src={src} alt={alt} loading="lazy" /></button>;
}
export function Lightbox({ src, onClose, title = 'Payment screenshot' }) {
  useEffect(() => { const k = (e) => e.key === 'Escape' && onClose(); window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, [onClose]);
  return <div className="lightbox" role="dialog" aria-modal="true" aria-label={title}><div className="lb-top"><span>{title}</span><button className="btn ghost" onClick={onClose}>Close</button></div><div className="lb-body"><img src={src} alt={title} /></div><div className="lb-bottom" /></div>;
}

export function CopyButton({ text, label = 'Copy', done = 'Copied' }) {
  const [ok, setOk] = useState(false);
  return <button className="btn ghost" onClick={async () => { try { await navigator.clipboard.writeText(text); setOk(true); setTimeout(() => setOk(false), 1600); } catch { window.prompt('Copy this:', text); } }}>{ok ? done : label}</button>;
}

export const addressBlock = (o) => [o.name, o.phone, o.address].filter(Boolean).join('\n');

// What happens to the order if the person logs "did not pick up" now. Mirrors lib/desk.js so the form can say it before the tap.
export function dnpOutcome(o, conf, L = (k) => LABEL_FALLBACK[k], fu = (c) => c) {
  if (!conf) return null;
  const inH = (h) => (h === 0 ? 'straight away' : `in ${h} h`);
  if (o.stage === 'confirm' && o.fuNo < 3) return { text: `Stays in ${L('tabConfirm')} as ${fu(`FU${o.fuNo + 1}`)}, due ${inH(conf.confirmHours[o.fuNo])}.`, tone: '' };
  if (o.stage === 'confirm') return { text: `Moves to ${L('tabPending')}. ${fu('Day 1')} is due ${inH(conf.pendingHours[0])}.`, tone: 'warn' };
  if (o.fuNo < 3) return { text: `Stays in ${L('tabPending')} as ${fu(`Day ${o.fuNo + 1}`)}, due ${inH(conf.pendingHours[o.fuNo])}.`, tone: '' };
  return { text: `This was the last follow-up. The order moves to ${L('tabCancelq')}, where the team takes the final decision.`, tone: 'bad' };
}

// ---------------------------------------------------------------- update-status sheet: choose an outcome, fill its form, save
// "#1300" -> "#1300-C", "#1300-C" -> "#1300-C2": the name the team gives the balance order in Shopify (same rule as the server, lib/orderKey.js)
export const nextCName = (name) => { const m = String(name || '').match(/^(.*?)(?:-C(\d*))?$/); return m && m[2] !== undefined && /-C\d*$/.test(String(name)) ? `${m[1]}-C${(Number(m[2] || 1) + 1)}` : `${name}-C`; };
const CHOICES = [
  ['confirm', 'actConfirm', (L) => `Customer confirmed. Moves to ${L('tabDispatch')}.`, 'good'],
  ['confirm_wa', 'actConfirmWa', (L) => `Customer confirmed on the team WhatsApp. Moves to ${L('tabDispatch')}.`, 'good'],
  ['dnp', 'actDnp', () => 'Did not pick up. Log the WhatsApp message.', 'warn'],
  ['partial_paid', 'actPartial', (L, conf, o) => (conf && conf.partialReplace === false ? `Customer paid part of the amount. Moves to ${L('tabDispatch')}.` : conf && conf.partialVia === 'shiprocket' ? `Customer paid part of the amount. This order closes; the website creates ${nextCName(o.orderName)} in Shiprocket for the balance.` : `Customer paid part of the amount. This order closes; you create ${nextCName(o.orderName)} in Shopify for the balance.`), 'violet'],
  ['to_ppq', 'actToPartialq', () => 'Customer will pay part of the amount. Moves to the Partial-pay queue for 3 follow-ups.', 'violet'],
  ['cancel', 'actCancel', () => 'Customer cancelled or cannot be reached. A reason is required.', 'bad'],
];

export function UpdateStatusSheet({ order: o, conf, now, offset, onClose, onDone, show, start = null }) {
  const { L, fu } = useLabels();
  const [choice, setChoice] = useState(start);
  const [busy, setBusy] = useState(false);
  const notDue = o.dueAt && new Date(o.dueAt).getTime() > now + offset + 60000;
  const run = async (fn, okText) => {
    setBusy(true);
    try { const r = await fn(); notifyDesk(); show(okText(r)); onDone(); }
    catch (e) { show(e.message, 'err'); if (e.status === 409) onDone(); } finally { setBusy(false); }
  };
  const post = (body) => api.post(`/desk/orders/${o.orderId}/action`, body);
  const visible = CHOICES.filter(([k]) => o.stage !== 'cancelq' || ['confirm', 'confirm_wa', 'partial_paid', 'cancel'].includes(k)); // Cancel queue: only a final decision, no more follow-up calls
  // Keyboard 1-6 picks the same tile a click would (only while the list of options is showing and nobody is typing).
  useEffect(() => {
    if (choice) return undefined;
    const onKey = (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target; if (t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;
      const hit = visible[Number(e.key) - 1];
      if (!hit) return;
      if (hit[0] === 'dnp' && notDue) return;
      setChoice(hit[0]);
    };
    window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey);
  }, [choice, notDue, o.stage]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Sheet title={`${L('btnUpdate')} · ${o.orderName} · ${tidyName(o.name) || 'No name'} · ${inr(o.total)}${o.financialStatus && /^paid$/i.test(o.financialStatus) ? ' Prepaid' : ' COD'}`} onClose={onClose}>
      {o.phone && <a className="btn sd-call us-call" href={`tel:${o.phone}`} aria-label={`${L('btnCall')} ${fmtPhone(o.phone)}`}><PhoneIcon /> {fmtPhone(o.phone)}</a>}
      <p className="muted">{tidyName(o.name) || 'No name'} · {o.stage === 'cancelq' ? L('tabCancelq') : o.stage === 'partialq' ? `Partial-pay follow-up ${o.fuNo}` : fu(o.stage === 'confirm' ? `FU${o.fuNo}` : `Day ${o.fuNo}`)} · {inr(o.total)}</p>
      {!choice && (
        <>
        <div className="sd-choices us-grid">
          {visible.map(([k, key, hint, tone], i) => {
            const off = k === 'dnp' && notDue;
            const text = off ? `Opens ${fmtWhen(o.dueAt)}` : hint(L, conf, o);
            return (
              <button key={k} className={`sd-choice ${tone}`} disabled={off} onClick={() => setChoice(k)} title={text}>
                <b><i className="us-key" aria-hidden="true">{i + 1}</i>{L(key)}</b><span>{text}</span>
              </button>
            );
          })}
        </div>
        <p className="us-keys">Press 1–{visible.length} on the keyboard</p>
        </>
      )}
      {choice === 'confirm' && (
        <>
          <p>{L('actConfirm')}: {o.orderName} for {inr(o.total)}? It moves to {L('tabDispatch')}.</p>
          <button className="btn big good" disabled={busy} onClick={() => run(() => post({ action: 'confirm' }), () => `${o.orderName} confirmed. It is now in ${L('tabDispatch')}.`)}>Yes, {L('actConfirm').toLowerCase()}</button>
        </>
      )}
      {choice === 'confirm_wa' && (
        <>
          <p>Confirmed via Team WhatsApp: {o.orderName} for {inr(o.total)}? It moves to {L('tabDispatch')}.</p>
          <button className="btn big good" disabled={busy} onClick={() => run(() => post({ action: 'confirm', via: 'team_whatsapp' }), () => `${o.orderName} confirmed via Team WhatsApp. It is now in ${L('tabDispatch')}.`)}>Yes, confirmed via Team WhatsApp</button>
        </>
      )}
      {choice === 'to_ppq' && <ToPartialqForm o={o} busy={busy} onSave={(note) => run(() => post({ action: 'to_partialq', note }), () => `${o.orderName} sent to the Partial-pay queue.`)} />}
      {choice === 'dnp' && <DnpForm o={o} conf={conf} busy={busy} onSave={(wa) => run(() => post({ action: 'dnp', whatsappShared: wa }), (r) => r.stage === 'pending' && o.stage === 'confirm' ? `${o.orderName}: no answer on ${fu('FU3')}. Moved to ${L('tabPending')}.` : r.stage === 'cancelq' ? `${o.orderName}: last follow-up got no answer. Moved to ${L('tabCancelq')} for a final decision.` : `${o.orderName}: ${L('actDnp')} saved. Next: ${fu(r.stage === 'pending' ? `Day ${r.fuNo}` : `FU${r.fuNo}`)}.`)} />}
      {choice === 'cancel' && <CancelForm o={o} conf={conf} busy={busy} onSave={(reason, note) => run(() => post({ action: 'cancel', reason, note }), (r) => { warnNotCancelled(o.orderName, r.cancelResult); return `${o.orderName} cancelled.`; })} />}
      {choice === 'partial_paid' && <PartialForm o={o} conf={conf} busy={busy} onSave={(fd) => run(() => api.upload(`/desk/orders/${o.orderId}/partial`, fd), (r) => (r && r.autoReplace && r.autoReplace.state === 'done' ? `${o.orderName} marked ${L('actPartial').toLowerCase()}. ${r.autoReplace.name}${r.autoReplace.total != null ? ` for ${inr(r.autoReplace.total)}` : ''} was created in Shiprocket${r.autoReplace.cancelError ? '' : ` and ${o.orderName} cancelled there`}. Nothing to do in Shopify. ${r.autoReplace.name} is now in ${L('tabDispatch')} at the packing slip step.${r.autoReplace.cancelError ? ` But Shiprocket would not cancel ${o.orderName} (${r.autoReplace.cancelError}): cancel ${o.orderName} in Shiprocket by hand.` : ''}` : r && r.createNext ? `${o.orderName} marked ${L('actPartial').toLowerCase()}. ${r.autoReplace && r.autoReplace.reason ? `Shiprocket could not do it automatically (${r.autoReplace.reason}). Do it in Shopify instead: cancel it there and create ${r.createNext.name}` : `Now cancel it in Shopify and create ${r.createNext.name}`}${r.createNext.total != null ? ` for ${inr(r.createNext.total)}` : ''}. It appears in ${L('tabDispatch')} by itself.` : `${o.orderName} marked ${L('actPartial').toLowerCase()}. It is now in ${L('tabDispatch')}.`))} />}
      {choice && !start && <button className="btn ghost" disabled={busy} onClick={() => setChoice(null)}>Back</button>}
    </Sheet>
  );
}

// Tell the person which system still has the order open after a cancel here.
export function warnNotCancelled(orderName, res) {
  if (!res) return;
  const bad = [['shopify', 'Shopify'], ['shiprocket', 'Shiprocket'], ['shipway', 'Shipway']].filter(([k]) => {
    const state = res[k] && res[k].state;
    return ['failed', 'blocked'].includes(state) || (k === 'shopify' && ['off', 'skipped'].includes(state));
  }).map(([k, name]) => `${name}: ${res[k].message || 'not cancelled'}`);
  if (bad.length) window.alert(`${orderName} is cancelled on the website, but cancel it by hand here:\n\n${bad.join('\n')}`);
}

function ToPartialqForm({ o, busy, onSave }) {
  const [note, setNote] = useState('');
  return (
    <>
      <p>Send {o.orderName} ({inr(o.total)}) to the Partial-pay queue? It is followed up 3 times there. After the 3rd follow-up it is confirmed automatically and moves to the Dispatch queue.</p>
      <label className="sheet-label" htmlFor="pq-note">Note (optional)</label>
      <textarea id="pq-note" className="sd-text" rows={2} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} placeholder="For example: customer will pay ₹200 by UPI tomorrow" />
      <button className="btn big good" disabled={busy} onClick={() => onSave(note.trim())}>Send to Partial-pay queue</button>
    </>
  );
}

function DnpForm({ o, conf, busy, onSave }) {
  const { L, fu } = useLabels();
  const [wa, setWa] = useState(null);
  const out = dnpOutcome(o, conf, L, fu);
  return (
    <>
      <p className="sd-q" id="wa-q">Did you share the WhatsApp message?</p>
      {o.wa ? <a className="btn ghost" href={o.wa} target="_blank" rel="noopener noreferrer">Open WhatsApp with the message</a> : <div className="banner">This order has no valid phone number, so WhatsApp cannot open.</div>}
      <div className="sd-yn" role="radiogroup" aria-labelledby="wa-q">
        <button role="radio" aria-checked={wa === true} className={wa === true ? 'on yes' : ''} onClick={() => setWa(true)}>Yes, shared</button>
        <button role="radio" aria-checked={wa === false} className={wa === false ? 'on no' : ''} onClick={() => setWa(false)}>No, not shared</button>
      </div>
      {out && <div className={`sd-next ${out.tone}`}><b>What happens next</b>{out.text}</div>}
      <button className="btn big" disabled={busy || wa === null} onClick={() => onSave(wa)}>{wa === null ? 'Choose Yes or No to save' : `Save ${L('actDnp')}`}</button>
    </>
  );
}

function CancelForm({ o, conf, busy, onSave }) {
  const reasons = (conf && conf.cancelReasons) || [];
  const [pick, setPick] = useState('');
  const [typed, setTyped] = useState('');
  const [note, setNote] = useState('');
  const other = pick === 'Other';
  const reason = other ? typed.trim() : pick;
  return (
    <>
      <p className="sd-q">Why is {o.orderName} being cancelled?</p>
      <div className="reasons" role="radiogroup" aria-label="Cancellation reason">
        {reasons.map((r) => <button key={r} role="radio" aria-checked={pick === r} className={`reason-opt ${pick === r ? 'on' : ''}`} onClick={() => setPick(r)}>{r}</button>)}
        {!reasons.includes('Other') && <button role="radio" aria-checked={other} className={`reason-opt ${other ? 'on' : ''}`} onClick={() => setPick('Other')}>Other</button>}
      </div>
      {other && <input type="text" placeholder="Type the reason" value={typed} maxLength={120} onChange={(e) => setTyped(e.target.value)} autoFocus />}
      <label className="sheet-label" htmlFor="cn">Note (optional)</label>
      <textarea id="cn" className="sd-text" rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Anything the next person should know" />
      <button className="btn big danger" disabled={busy || reason.length < 2} onClick={() => onSave(reason, note)}>Cancel this order</button>
    </>
  );
}

function PartialForm({ o, conf, busy, onSave }) {
  const [amount, setAmount] = useState('');
  const [notes, setNotes] = useState('');
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState(null);
  const [err, setErr] = useState('');
  const need = !conf || conf.requireScreenshot;
  const n = Number(amount);
  const total = o.total;
  const okAmt = Number.isFinite(n) && n > 0 && (total == null || n < total);
  useEffect(() => () => preview && URL.revokeObjectURL(preview), [preview]);
  const pick = async (e) => {
    const f = e.target.files && e.target.files[0]; if (!f) return;
    setErr('');
    try { const c = await compressPhoto(f); setFile(c); setPreview(URL.createObjectURL(c)); } catch (x) { setErr(x.message); }
  };
  const submit = () => { const fd = new FormData(); fd.append('amount', String(n)); fd.append('notes', notes); if (file) fd.append('screenshot', file); onSave(fd); };
  const q = (p) => Math.max(1, Math.round((total * p) / 10) * 10);
  return (
    <>
      <label className="sheet-label" htmlFor="pa">Amount paid by the customer ({total != null ? `order total ${inr(total)}` : 'order total unknown'})</label>
      <div className="amount-row"><span>₹</span><input id="pa" type="text" inputMode="decimal" autoComplete="off" autoFocus value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))} placeholder="0" /></div>
      {total > 0 && <div className="chips">{[0.25, 0.5, 0.75].map((p) => <button key={p} className="btn ghost" onClick={() => setAmount(String(q(p)))}>{inr(q(p))}</button>)}</div>}
      {amount && !okAmt && <div className="banner err">Enter an amount above ₹0 and below {inr(total)}. If the customer paid everything, use Confirmed.</div>}
      {okAmt && total != null && <div className="sd-next"><b>Balance to collect on delivery</b>{inr(total - n)}</div>}
      {okAmt && total != null && !(conf && conf.partialReplace === false) && (conf && conf.partialVia === 'shiprocket'
        ? <div className="sd-next"><b>What happens next</b>The website creates {nextCName(o.orderName)} in Shiprocket to collect {inr(total - n)} and cancels {o.orderName} there. Nothing to do in Shopify. {nextCName(o.orderName)} then confirms itself and lands in Dispatch at the packing slip step. If Shiprocket cannot do it, you will be told to do it in Shopify instead.</div>
        : <div className="sd-next"><b>Next, in Shopify</b>Cancel {o.orderName} and create {nextCName(o.orderName)} with the total set to {inr(total - n)}. {nextCName(o.orderName)} then confirms itself and lands in Dispatch at the packing slip step.</div>)}
      <label className="sheet-label" htmlFor="ps">Payment screenshot{need ? '' : ' (optional)'}</label>
      <input id="ps" type="file" accept="image/*" onChange={pick} />
      {preview && <div className="photo-pick"><img src={preview} alt="Screenshot to upload" /></div>}
      {err && <div className="banner err">{err}</div>}
      <label className="sheet-label" htmlFor="pn">Notes (optional)</label>
      <textarea id="pn" className="sd-text" rows={2} maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="UPI reference, who paid, when the balance will be paid…" />
      <button className="btn big" disabled={busy || !okAmt || (need && !file)} onClick={submit}>{need && !file ? 'Attach the screenshot to save' : 'Save partial payment'}</button>
    </>
  );
}

// ---------------------------------------------------------------- who has this order
// admin: a pick-list to give the order to someone (or take it back). A team member: "Take it" on an order nobody holds. Nothing at all when the column has assignment Off.
export function AssigneeRow({ o, mode, isAdmin, me, people, onAssign }) {
  if (!mode || mode === 'off') return null;
  const mine = o.assignee && String(o.assignee.id) === String(me);
  if (isAdmin) {
    return (
      <label className={`sd-assign ${o.assignee ? (o.assignee.auto ? 'auto' : 'manual') : 'none'}`} title={o.assignee ? (o.assignee.auto ? 'Assigned automatically' : 'Assigned by an admin') : 'Nobody has this order yet'}>
        <span aria-hidden="true">👤</span>
        <select value={o.assignee ? o.assignee.id : ''} onChange={(e) => onAssign(o.orderId, e.target.value)} aria-label={`Assigned to, order ${o.orderName}`}>
          <option value="">{o.assignee ? 'Unassign' : 'Assign to…'}</option>
          {o.assignee && !people.some((p) => p.id === o.assignee.id) && <option value={o.assignee.id}>{o.assignee.name}</option>}
          {people.map((p) => <option key={p.id} value={p.id}>{personLabel(p, people)}</option>)}
        </select>
      </label>
    );
  }
  if (o.assignee) return <span className={`sd-assign ${mine ? 'mine' : 'auto'}`}><span aria-hidden="true">👤</span>{mine ? 'Yours' : o.assignee.name}</span>;
  return <button className="sd-assign none take" onClick={() => onAssign(o.orderId, 'me')}>＋ Take this order</button>;
}

// Plain "do it for this order" helper used by both boards.
export function useAssign({ reload, show }) {
  return useCallback(async (orderId, userId) => {
    try { await api.post(`/desk/orders/${orderId}/assign`, { userId: userId || null }); notifyDesk(); reload(); }
    catch (e) { show(e.message, 'err'); if (e.status === 409) reload(); }
  }, [reload, show]);
}

// Dropdown at the top of a board: whose orders to show.
export function WhoFilter({ value, onChange, people, show = true }) {
  if (!show) return null;
  return (
    <label className="sd-who-filter"><span>Show</span>
      <select value={value} onChange={(e) => onChange(e.target.value)} aria-label="Whose orders">
        <option value="">Everyone's orders</option><option value="me">Mine</option><option value="none">Unassigned</option>
        {people.length > 0 && <optgroup label="By person">{people.map((p) => <option key={p.id} value={p.id}>{personLabel(p, people)}</option>)}</optgroup>}
      </select>
    </label>
  );
}

// Pick several orders and give them to one person: used by the Cancel, Partial-pay, Refund and On-hold queues. Admins only, and only where assignment is on.
// items: every order on the page. Returns { picked, pick, bar }: put `bar` above the cards, and give each card `picked` / `onPick={pick}`.
export function useBulkAssign({ items, enabled, people, reload, show }) {
  const [picked, setPicked] = useState([]); const [busy, setBusy] = useState(false);
  const pick = useCallback((id) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id])), []);
  const key = items.map((o) => o.orderId).join(',');
  useEffect(() => { setPicked((p) => { const keep = p.filter((id) => items.some((o) => o.orderId === id)); return keep.length === p.length ? p : keep; }); }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const apply = async (userId) => {
    setBusy(true);
    try {
      const r = await api.post('/desk/assign/bulk', { orderIds: picked, userId: userId || null });
      notifyDesk(); show(r.failed.length ? `${r.done} updated, ${r.failed.length} could not be changed. ${r.failed[0].error}` : `${r.done} order${r.done === 1 ? '' : 's'} updated.`, r.failed.length ? 'err' : 'ok');
      setPicked([]); reload();
    } catch (e) { show(e.message, 'err'); } finally { setBusy(false); }
  };
  const bar = enabled && picked.length > 0 ? <BulkBar count={picked.length} people={people} busy={busy} onAssign={apply} onUnassign={() => apply('')} onClear={() => setPicked([])} /> : null;
  return { picked, pick, bar };
}

// Tiny per-person count under a column title: "Asha 4 · Bala 3 · Unassigned 1".
export function Workload({ items }) {
  if (!items.length) return null;
  const m = new Map();
  for (const o of items) { const k = o.assignee ? o.assignee.name : 'Unassigned'; m.set(k, (m.get(k) || 0) + 1); }
  return <div className="dq-load">{[...m].map(([k, n]) => <span key={k} className={k === 'Unassigned' ? 'un' : ''}>{k} <b>{n}</b></span>)}</div>;
}

// ---------------------------------------------------------------- the card in Confirm queue and Pending: only what the caller needs
// Four lines: who/what/how much, the customer and the main item, the last attempt, then the buttons. Same actions as before;
// Refund moved into the ⋯ menu so a wrong tap costs nothing.
export const PhoneIcon = () => <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.2 1.5h2.3l1 3-1.4 1c.7 1.4 1.9 2.6 3.3 3.3l1-1.4 3 1v2.3c0 .8-.7 1.5-1.5 1.5C6.6 12.2 3.8 9.4 3.2 3c0-.8.5-1.5 1.5-1.5Z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" /></svg>;
export function QueueCard({ o, now, offset, canAct, onUpdate, onOpen, assign = null, picked = null, onPick = null }) {
  const { L } = useLabels();
  const late = o.dueAt && new Date(o.dueAt).getTime() < now + offset - (o.stage === 'pending' ? 6 : 2) * 3600e3;
  const ready = o.dueAt && new Date(o.dueAt).getTime() <= now + offset;
  const rf = useRefund(o, canAct);
  const it = itemsShort(o.items);
  const urgent = (o.rtoRisk && o.rtoRisk.level === 'high') || (o.dueAt && new Date(o.dueAt).getTime() - (now + offset) <= 2 * 3600e3);
  return (
    <article className={`sd-card qc ${o.stage} fu${o.fuNo} ${late ? 'late' : ready ? 'ready' : ''} tone-${late ? 'late' : ready ? 'due' : 'ok'}${picked ? ' selected' : ''}`} aria-label={`${o.orderName}, ${o.status}`}>
      <header className="qc-top">
        {onPick && <input type="checkbox" className="dq-pick" checked={!!picked} onChange={() => onPick(o.orderId)} aria-label={`Select ${o.orderName}`} />}
        <button className="link" onClick={() => onOpen(o.orderId)}>{o.orderName}</button>
        <span className="qc-amt">{inr(o.total)}</span>
        <PayTag o={o} risk={false} />
        <span className="grow" />
        {assign && <AssigneeChip o={o} {...assign} />}
        <MoreMenu className="sm" items={[rf.item]} />
      </header>
      {(urgent || o.stage === 'pending') && <div className="qc-chips"><PayTag o={o} pay={false} /><DueChip o={o} now={now} offset={offset} urgentOnly={o.stage !== 'pending'} /></div>}
      <div className="qc-who"><b>{tidyName(o.name) || 'No name'}</b>{o.city ? <span className="qc-city">{o.city}</span> : null}</div>
      <div className="qc-item" title={it.full}>{it.main ? <>{it.main}{it.extra ? <em className="qc-plus"> +{it.extra}</em> : null}</> : 'Items not loaded'}</div>
      {o.lastAction && <div className="qc-last" title={fmtWhen(o.lastAction.at)}>Last: {o.lastAction.label}</div>}
      <div className="qc-actions">
        {o.phone ? <a className="btn sd-call" href={`tel:${o.phone}`} aria-label={`${L('btnCall')} ${fmtPhone(o.phone)}`}><PhoneIcon /> {L('btnCall') || 'Call'}<span className="qc-num">{fmtPhone(o.phone).replace(/^\+91\s/, '')}</span></a> : <span className="btn ghost" aria-disabled="true">No phone number</span>}
        {canAct && <button className="btn ghost sd-update" onClick={() => onUpdate(o)}>{L('btnUpdate')}</button>}
      </div>
      {rf.sheet}
    </article>
  );
}

// ---------------------------------------------------------------- a card that a teammate moved: stay for 3 seconds with a note, then fade
// Compares each refresh of a board with the one before. Display only: it never changes the data, and stays quiet for the person's own actions
// (every own action fires 'desk-changed') and when a filter changed what the board shows.
export function useVanishNotes(columns, { scope = '', colLabel = (n) => `column ${n}` } = {}) {
  const prev = useRef(null); const mute = useRef(0); const timers = useRef([]); const seq = useRef(0);
  const [ghosts, setGhosts] = useState([]);
  useEffect(() => {
    const quiet = () => { mute.current = Date.now() + 5000; };
    window.addEventListener('desk-changed', quiet);
    return () => { window.removeEventListener('desk-changed', quiet); timers.current.forEach(clearTimeout); };
  }, []);
  useEffect(() => {
    if (!columns) return;
    const snap = new Map();
    Object.entries(columns).forEach(([col, list]) => (list || []).forEach((o, i) => snap.set(o.orderId, { col: Number(col), i, o })));
    const before = prev.current; prev.current = { scope, snap };
    if (!before || before.scope !== scope || Date.now() < mute.current) return;
    const add = [];
    before.snap.forEach((was, id) => {
      const now = snap.get(id);
      if (now && now.col === was.col) return;
      const by = now && now.o.lastAction && now.o.lastAction.by;
      const note = now ? `${was.o.orderName} moved to ${colLabel(now.col)}${by ? ` by ${by}` : ''}` : `${was.o.orderName} was updated and left this queue`;
      add.push({ id: `${id}-${seq.current++}`, col: was.col, i: was.i, o: was.o, note });
    });
    if (!add.length || add.length > 5) return; // a big change (a sync, a bulk move) is not worth five notes
    setGhosts((g) => [...g, ...add]);
    add.forEach((a) => timers.current.push(setTimeout(() => setGhosts((g) => g.filter((x) => x.id !== a.id)), 3000)));
  }, [columns, scope]); // eslint-disable-line react-hooks/exhaustive-deps
  return { ghosts };
}
export function GhostCard({ g, now, offset }) {
  return (
    <div className="ghost-wrap" role="status">
      <div className="ghost-note">{g.note}</div>
      <div className="ghost-card" aria-hidden="true"><QueueCard o={g.o} now={now} offset={offset} canAct={false} onUpdate={() => {}} onOpen={() => {}} /></div>
    </div>
  );
}

// ---------------------------------------------------------------- Refund queue: the button on prepaid and partial-paid orders
// Shows only when the server says the order is refundable (o.refundable = { kind: 'prepaid' | 'partial', amount }). It owns its own sheet and
// shows the answer inside it, so it still works when the card disappears from the list a moment later. The lists reload when the sheet is closed.
export function RefundButton({ o, canAct = true, className = 'btn ghost dq-cancel' }) {
  const [open, setOpen] = useState(false);
  if (!canAct || !o || !o.refundable) return null;
  const kind = o.refundable.kind === 'prepaid' ? 'Prepaid' : 'Partial paid';
  return (
    <>
      <button className={className} onClick={() => setOpen(true)} title={`${kind}: send to the Refund queue`}>↩ Refund</button>
      {open && <RefundSendSheet o={o} onClose={(changed) => { setOpen(false); if (changed) { notifyDesk(); window.dispatchEvent(new Event('desk-refresh')); } }} />}
    </>
  );
}

// The same Refund action, for the ⋯ menu: `item` goes in the menu, `sheet` is rendered once on the card (outside the menu, so closing the menu never closes the sheet).
export function useRefund(o, canAct = true) {
  const [open, setOpen] = useState(false);
  if (!canAct || !o || !o.refundable) return { item: null, sheet: null };
  const kind = o.refundable.kind === 'prepaid' ? 'Prepaid' : 'Partial paid';
  return {
    item: { key: 'refund', label: 'Refund', hint: `${kind}: send to the Refund queue`, onClick: () => setOpen(true) },
    sheet: open ? <RefundSendSheet o={o} onClose={(changed) => { setOpen(false); if (changed) { notifyDesk(); window.dispatchEvent(new Event('desk-refresh')); } }} /> : null,
  };
}

function RefundSendSheet({ o, onClose }) {
  const [note, setNote] = useState(''); const [busy, setBusy] = useState(false); const [err, setErr] = useState(''); const [done, setDone] = useState(false);
  const r = o.refundable;
  const submit = async () => {
    setBusy(true); setErr('');
    try { await api.post(`/desk/orders/${o.orderId}/action`, { action: 'to_refundq', note: note.trim() }); setDone(true); }
    catch (e) { setErr(e.message); if (e.status === 409) setDone(false); } finally { setBusy(false); }
  };
  return (
    <Sheet title={`Refund · ${o.orderName}`} onClose={() => onClose(done)}>
      <p className="muted">{tidyName(o.name) || 'No name'} · {inr(o.total)} · {r.kind === 'prepaid' ? 'Prepaid' : 'Partial paid'}{r.amount != null ? ` · to refund ${inr(r.amount)}` : ''}</p>
      {done ? (
        <>
          <div className="banner">{o.orderName} is in the Refund queue. Next: Step 1, Process refund.</div>
          <button className="btn big good" onClick={() => onClose(true)}>Close</button>
        </>
      ) : (
        <>
          <p>This takes {o.orderName} out of its queue so nothing is packed or shipped for it. Nothing is cancelled yet: that happens when the refund is processed.</p>
          <label className="sheet-label" htmlFor="rf-note">Note (required): why is it being refunded?</label>
          <textarea id="rf-note" className="sd-text" rows={3} maxLength={300} autoFocus value={note} onChange={(e) => setNote(e.target.value)} placeholder="For example: customer cancelled on call, wants money back" />
          {err && <div className="banner warn">{err}</div>}
          <button className="btn big good" disabled={busy || note.trim().length < 3} onClick={submit}>{busy ? 'Sending…' : 'Send to Refund queue'}</button>
        </>
      )}
    </Sheet>
  );
}

// ---------------------------------------------------------------- several photos in one go (package photos, manifest photos)
// Take photos with the camera one after another, or pick many from the gallery at once. Each is shrunk on the phone before upload.
export function MultiPhotoField({ label, files, setFiles, required, max = 10, hint }) {
  const [previews, setPreviews] = useState([]); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const urls = useRef([]);
  useEffect(() => () => urls.current.forEach((u) => URL.revokeObjectURL(u)), []);
  const add = async (e) => {
    const picked = [...(e.target.files || [])]; e.target.value = '';
    if (!picked.length) return;
    setErr('');
    const room = max - files.length;
    if (picked.length > room) setErr(`You can add ${max} photos at most. Only the first ${room} were added.`);
    setBusy(true);
    const okF = []; const okU = [];
    for (const f of picked.slice(0, Math.max(0, room))) {
      try { const c = await compressPhoto(f); const u = URL.createObjectURL(c); urls.current.push(u); okF.push(c); okU.push(u); } catch (x) { setErr(x.message); }
    }
    setFiles((cur) => [...cur, ...okF]); setPreviews((cur) => [...cur, ...okU]); setBusy(false);
  };
  const drop = (i) => { setFiles((cur) => cur.filter((_, k) => k !== i)); setPreviews((cur) => cur.filter((_, k) => k !== i)); };
  const full = files.length >= max;
  return (
    <>
      <div className="sheet-label">{label}{required ? '' : ' (optional)'} <span className="muted">· {files.length} of {max}</span></div>
      {hint && <small className="muted">{hint}</small>}
      {previews.length > 0 && (
        <div className="multi-photos">
          {previews.map((u, i) => <figure key={u}><img src={u} alt={`${label} ${i + 1}`} /><button type="button" className="x" aria-label={`Remove photo ${i + 1}`} onClick={() => drop(i)}>✕</button></figure>)}
        </div>
      )}
      <div className="multi-add">
        <label className={`btn ghost ${full || busy ? 'is-off' : ''}`}>📷 {files.length ? 'Take another' : 'Take a photo'}<input type="file" accept="image/*" capture="environment" disabled={full || busy} onChange={add} hidden /></label>
        <label className={`btn ghost ${full || busy ? 'is-off' : ''}`}>🖼 Choose photos<input type="file" accept="image/*" multiple disabled={full || busy} onChange={add} hidden /></label>
      </div>
      {busy && <small className="muted">Preparing photos…</small>}
      {err && <div className="banner err">{err}</div>}
    </>
  );
}

// ---------------------------------------------------------------- order drawer: everything about one order
const packedPhotos = (p) => (p.photoIds && p.photoIds.length ? p.photoIds : p.photoId ? [p.photoId] : []);
const manifestPhotos = (h) => (h.manifestIds && h.manifestIds.length ? h.manifestIds : h.manifestId ? [h.manifestId] : []);
const D = (s) => (s ? new Date(s).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' }) : '—');

// ---------------------------------------------------------------- order panel: History helpers (display only)
const KEY_SYSTEM = ['cancel', 'auto_cancel', 'shopify_cancel', 'to_cancelq', 'confirm', 'dispatch', 'to_pending', 'to_partialq', 'to_refundq', 'partial_paid'];
const isSystemLine = (e) => (/^system$/i.test(e.by || '') || e.action === 'enter_queue' || (e.action === 'assign' && /\(auto\)|automatic/i.test(e.label || ''))) && !KEY_SYSTEM.includes(e.action);
const istDay = (d) => new Date(d).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const dayHeading = (at, nowMs) => {
  const k = istDay(at);
  if (k === istDay(nowMs)) return 'Today';
  if (k === istDay(nowMs - 86400000)) return 'Yesterday';
  return new Date(at).toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short' });
};
const dotTone = (e) => (['confirm', 'partial_paid', 'dispatch'].includes(e.action) ? 'good' : ['cancel', 'auto_cancel', 'shopify_cancel'].includes(e.action) ? 'bad' : ['dnp', 'to_pending', 'hold'].includes(e.action) ? 'warn' : '');
function HistoryList({ log, now }) {
  const [mode, setMode] = useState('key');
  const all = [...log].reverse();
  const rows = mode === 'key' ? all.filter((e) => !isSystemLine(e)) : all;
  const groups = [];
  rows.forEach((e) => { const h = dayHeading(e.at, now); const g = groups[groups.length - 1]; if (g && g.h === h) g.items.push(e); else groups.push({ h, items: [e] }); });
  return (
    <>
      <div className="od-histbar">
        <div className="sd-seg od-histfilter" role="group" aria-label="History filter">
          <button type="button" className={mode === 'key' ? 'on' : ''} onClick={() => setMode('key')}>Key events</button>
          <button type="button" className={mode === 'all' ? 'on' : ''} onClick={() => setMode('all')}>Everything</button>
        </div>
        <span className="od-legend" aria-label="Colour key"><i className="good" /> confirmed <i className="warn" /> no answer / hold <i className="bad" /> cancelled</span>
      </div>
      {rows.length === 0 ? <p className="muted">No key events yet. Switch to Everything to see system notes.</p> : groups.map((g) => (
        <section key={g.h} className="od-day">
          <h4>{g.h}</h4>
          <ol className="timeline">
            {g.items.map((e, i) => {
              const sys = isSystemLine(e);
              return (
                <li key={i} className={`${dotTone(e)} ${sys ? 'sys' : 'human'}`}>
                  <div className="tl-main">{!sys && e.by && !/^system$/i.test(e.by) ? <span className="tl-ini" title={e.by}>{initials(e.by)}</span> : null}<b>{e.label}</b></div>
                  <div className="tl-sub">{e.by} · {fmtWhen(e.at)}</div>
                  {e.note && <div className="tl-note">“{e.note}”</div>}
                </li>
              );
            })}
          </ol>
        </section>
      ))}
    </>
  );
}
const SHIP_STEPS = [['slip', 'Label'], ['awb', 'Pickup'], ['packed', 'Packed'], ['handover', 'Handed over']];

const DRAWER_TABS = [['history', 'History'], ['order', 'Order'], ['marketing', 'Marketing']];
const CALL_STAGES = ['confirm', 'pending', 'cancelq']; // where the Update status sheet applies
export function OrderDrawer({ orderId, onClose }) {
  const { data, error, loading, reload } = useApi(`/desk/orders/${orderId}`);
  const { L, fu } = useLabels();
  const { user } = useStaff();
  const conf = useDeskConfig();
  const [toast, show] = useToast();
  const { now, offset } = useClock(data && data.now);
  const [tab, setTab] = useState('history');
  const [shot, setShot] = useState(null);
  const [proof, setProof] = useState(null); // { src, title }
  const [sheet, setSheet] = useState(false);
  useAutoRefresh(reload, 10); // keeps History and the status in step with what teammates do
  // When a refresh brings a new line into History, say so for a few seconds instead of changing the panel silently.
  const seenLen = useRef(null); const [fresh, setFresh] = useState(null);
  useEffect(() => {
    if (!data || !data.log) return undefined;
    const n = data.log.length; const prev = seenLen.current; seenLen.current = n;
    if (prev == null || n <= prev) return undefined;
    setFresh(data.log[n - 1]); const t = setTimeout(() => setFresh(null), 6000);
    return () => clearTimeout(t);
  }, [data]);
  useEffect(() => { window.addEventListener('desk-changed', reload); return () => window.removeEventListener('desk-changed', reload); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const c = data && data.card; const s = data && data.shopify;
  const m = (s && s.marketing) || {};
  const admin = isAdmin(user);
  const assignable = !!c && admin && ['confirm', 'pending', 'cancelq', 'partialq'].includes(c.stage);
  const asg = useApi('/desk/assign/config', undefined, assignable);
  useEffect(() => { const k = (e) => e.key === 'Escape' && !sheet && onClose(); window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, [onClose, sheet]);
  const slotKey = c ? (c.stage === 'confirm' || c.stage === 'pending' ? `${c.stage}${c.fuNo}` : c.stage) : '';
  const mode = assignable && asg.data && asg.data.config && asg.data.config.slots && asg.data.config.slots[slotKey] ? asg.data.config.slots[slotKey].mode : 'off';
  const people = assignable && asg.data ? peopleFor(asg.data.team || [], 'confirmation') : [];
  const assignTo = async (userId) => {
    try { await api.post(`/desk/orders/${orderId}/assign`, { userId: userId || null }); notifyDesk(); window.dispatchEvent(new Event('desk-refresh')); reload(); }
    catch (e) { show(e.message, 'err'); if (e.status === 409) reload(); }
  };
  const canUpdate = !!c && data.inQueue && CALL_STAGES.includes(c.stage) && can(user, 'confirmation');
  const items = (c && c.itemsList) || [];
  return (
    <>
      <div className="drawer-bg" onClick={onClose} />
      <aside className="drawer sd-drawer od" role="dialog" aria-modal="true" aria-label={`Order ${orderId}`}>
        <div className="od-head">
          <div className="od-title">
            <h2>{c ? c.orderName : `#${orderId}`}</h2>
            {c && <><span className="od-amt">{inr(c.total)}</span><PayTag o={c} /></>}
            <span className="grow" />
            <button type="button" className="od-x" onClick={onClose} aria-label="Close order">✕</button>
          </div>
          {error && <div className="banner err">{error}</div>}
          {loading && !data && <SkeletonRows n={3} />}
          {data && (
            <>
              <div className="od-cust"><b>{tidyName(c.name) || 'No name'}</b>{c.city ? <span> · {c.city}</span> : null}{c.dueAt && CALL_STAGES.includes(c.stage) ? <DueChip o={c} now={now} offset={offset} /> : null}{data.shipway && data.shipway.status && (c.stage === 'dispatched' || c.dispatch) ? <span className={`od-courier ${courierProblem(data.shipway) ? 'bad' : ''}`} title={data.shipway.status}>{(data.shipway.provider === 'shiprocket') ? 'Shiprocket' : 'Shipway'}: <b>{courierLabel(data.shipway)}</b></span> : null}</div>
              {(c.stage === 'dispatched' || c.dispatch) && c.dq && (
                <ol className="od-prog" aria-label="Dispatch steps">
                  {SHIP_STEPS.map(([k, label]) => { const done = k === 'handover' ? !!(c.dq.handover || c.dispatch) : !!c.dq[k]; return <li key={k} className={done ? 'done' : ''}><i />{label}</li>; })}
                </ol>
              )}
              <div className="sd-dhead"><StageTag stage={data.inQueue ? c.stage : 'none'}>{c.status}</StageTag>{c.stage === 'confirm' || c.stage === 'pending' ? <Ladder stage={c.stage} fuNo={c.fuNo} dnpCount={c.dnpCount} /> : null}</div>
              <div className="od-actions">
                {c.phone ? <a className="btn sd-call" href={`tel:${c.phone}`}><PhoneIcon /> {L('btnCall') || 'Call'} {fmtPhone(c.phone)}</a> : <span className="btn ghost" aria-disabled="true">No phone number</span>}
                {c.wa && <a className="btn ghost" href={c.wa} target="_blank" rel="noopener noreferrer">WhatsApp</a>}
                {canUpdate && <button type="button" className="btn ghost sd-update" onClick={() => setSheet(true)}>{L('btnUpdate')}</button>}
                {assignable && mode !== 'off' && (
                  <label className="od-assign" title="Who has this order">
                    <select value={c.assignee ? c.assignee.id : ''} onChange={(e) => assignTo(e.target.value)} aria-label="Assign this order">
                      <option value="">{c.assignee ? 'Unassign' : 'Assign to…'}</option>
                      {c.assignee && !people.some((p) => p.id === c.assignee.id) && <option value={c.assignee.id}>{c.assignee.name}</option>}
                      {people.map((p) => <option key={p.id} value={p.id}>{personLabel(p, people)}</option>)}
                    </select>
                  </label>
                )}
              </div>
              {!data.inQueue && <div className="banner" style={{ margin: '10px 0 0' }}>This order is older than the queue start date ({data.queueStart}), so it is not in the confirm queue. An admin can move the start date back in Settings.</div>}
              {fresh && <div className="od-fresh" role="status">Updated just now: <b>{fresh.label}</b>{fresh.by ? ` · ${fresh.by}` : ''}</div>}
              <div className="od-tabs" role="tablist" aria-label="Order details">
                {DRAWER_TABS.map(([k, label]) => <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{label}{k === 'history' && data.log.length ? <span className="sd-count">{data.log.length}</span> : null}</button>)}
              </div>
            </>
          )}
        </div>
        {data && (
          <div className="od-body">
            {tab === 'history' && (
              <>
                {data.log.length === 0 ? <p className="muted">No follow-ups yet.</p> : <HistoryList log={data.log} now={now + offset} />}
              </>
            )}
            {tab === 'order' && (
              <>
                <p className="muted od-line">Placed {D(c.orderAt || (s && s.createdAt))} (IST){c.payment ? ` · ${c.payment}` : ''}</p>
                <div className="od-cols">
                  <div>
                    <h3 className="sd-h">Customer</h3>
                    <dl className="kv">
                      <dt>Name</dt><dd>{tidyName(c.name) || '—'}</dd>
                      <dt>Phone</dt><dd>{c.phone ? <a href={`tel:${c.phone}`}>{fmtPhone(c.phone)}</a> : '—'}</dd>
                      <dt>Email</dt><dd>{c.email || '—'}</dd>
                      <dt>Address</dt><dd style={{ whiteSpace: 'pre-wrap' }}>{c.address || '—'}{s && s.address && s.address.country ? `, ${s.address.country}` : ''}</dd>
                    </dl>
                    {c.address && <CopyButton text={addressBlock(c)} label="Copy address" />}
                    {s && s.note && <dl className="kv"><dt>Order note</dt><dd style={{ whiteSpace: 'pre-wrap' }}>{s.note}</dd></dl>}
                    <h3 className="sd-h">Items</h3>
                    {items.length ? (
                      <table><thead><tr><th>Item</th><th className="num">Qty</th><th className="num">Price</th></tr></thead>
                        <tbody>{items.map((i, k) => <tr key={k}><td style={{ whiteSpace: 'normal' }}>{i.title}{i.variantTitle && <span className="muted"> · {i.variantTitle}</span>}{i.sku && <span className="muted"> · {i.sku}</span>}</td><td className="num">{i.quantity}</td><td className="num">{inr(i.price)}</td></tr>)}</tbody></table>
                    ) : <p className="muted">No items loaded yet.</p>}
                  </div>
                  <div>
                    <h3 className="sd-h">Payment</h3>
                    {s && (
                      <dl className="kv">
                        <dt>Subtotal</dt><dd>{inr(s.subtotal)}</dd><dt>Shipping</dt><dd>{inr(s.shipping)}</dd><dt>Discounts</dt><dd>{s.discounts ? `− ${inr(s.discounts)}` : '—'}</dd>
                        <dt>Order total</dt><dd><b>{inr(s.total)}</b></dd>
                        <dt>Method</dt><dd>{(s.paymentGateways || []).join(', ') || '—'}</dd>
                        <dt>Shopify status</dt><dd>{nice(s.financialStatus) || '—'} · {nice(s.fulfillmentStatus) || 'Unfulfilled'}</dd>
                        <dt>To collect</dt><dd><b>{inr(c.collect)}</b></dd>
                      </dl>
                    )}
                    {c.partial && (
                      <div className="sd-box violet">
                        <b>Partial payment · {inr(c.partial.amount)} received</b>
                        <span>Balance {inr(c.partial.balance)} · taken by {c.partial.byName} on {c.partial.fromFu} · {D(c.partial.at)}</span>
                        {c.partial.notes && <span>“{c.partial.notes}”</span>}
                        {c.partial.screenshotId && <ShotImg id={c.partial.screenshotId} onOpen={setShot} />}
                      </div>
                    )}
                    {c.replacement && !c.replacementOf && (c.replacement.awaiting
                      ? <div className="sd-box warn"><b>Waiting for {c.replacement.expectedName || 'the -C order'}</b><span>Cancel this order in Shopify and create {c.replacement.expectedName || 'the -C order'}{c.replacement.expectedTotal != null ? ` with the total set to ${inr(c.replacement.expectedTotal)}` : ''}. It enters Dispatch by itself after the next Shopify sync.</span></div>
                      : <div className="sd-box good"><b>Replaced by {c.replacement.name}</b><span>The balance is collected on {c.replacement.name}; nothing to refund.</span></div>)}
                    {c.replacementOf && <div className="sd-box violet"><b>Balance order of {c.replacesName}</b><span>{c.paidEarlier ? `${inr(c.paidEarlier)} was already received on ${c.replacesName}. ` : ''}Confirmed automatically, so it starts at the packing slip step.</span></div>}
                    {c.cancel && <div className="sd-box bad"><b>Cancelled: {c.cancel.reason}</b><span>{c.cancel.auto ? 'Automatically' : `By ${c.cancel.byName}`} · {D(c.cancel.at)}{c.cancel.fromStage ? ` · from ${STAGE_NAME[c.cancel.fromStage] || c.cancel.fromStage}` : ''}</span>{c.cancel.note && <span>“{c.cancel.note}”</span>}{c.refundDue && <span><b>Refund due:</b> {inr(c.partial.amount)} was received before the cancellation.</span>}</div>}
                    {c.dispatch && <div className="sd-box good"><b>Dispatched {D(c.dispatch.at)}</b><span>By {c.dispatch.byName}{c.dispatch.courier ? ` · ${c.dispatch.courier}` : ''}{c.dispatch.awb ? ` · AWB ${c.dispatch.awb}` : ''}</span>{c.dispatch.note && <span>“{c.dispatch.note}”</span>}</div>}
                    {c.dq && (c.dq.slip || c.dq.packed || c.dq.handover || c.dq.hold) && (
                      <div className="sd-box">
                        <b>Dispatch queue</b>
                        {c.dq.hold && <span><b>On hold</b> since {D(c.dq.hold.at)} · {c.dq.hold.byName}{c.dq.hold.note ? ` · “${c.dq.hold.note}”` : ''}</span>}
                        {c.dq.slip && <span>Generate label done · {c.dq.slip.byName} · {D(c.dq.slip.at)}{c.dq.slip.late ? ' · late' : ''}</span>}
                        {c.dq.packed && <span>Packed · {c.dq.packed.byName} · {D(c.dq.packed.at)} · AWB {c.dq.packed.awb}{c.dq.packed.late ? ' · late' : ''}</span>}
                        {c.dq.packed && packedPhotos(c.dq.packed).map((id, i) => <ProofImg key={id} id={id} alt={`Photo of the package ${i + 1}`} onOpen={(src, title) => setProof({ src, title })} />)}
                        {c.dq.handover && <span>Handed over · {c.dq.handover.byName} · {D(c.dq.handover.at)}{c.dq.handover.late ? ' · late' : ''}</span>}
                        {c.dq.handover && manifestPhotos(c.dq.handover).map((id, i) => <ProofImg key={id} id={id} alt={`Photo of the manifest ${i + 1}`} onOpen={(src, title) => setProof({ src, title })} />)}
                      </div>
                    )}
                    {data.shipway && <p className="muted">{(data.shipway.provider === 'shiprocket') ? 'Shiprocket' : 'Shipway'}: <b>{data.shipway.status}</b>{data.shipway.carrier ? ` · ${data.shipway.carrier}` : ''}{data.shipway.awb ? ` · AWB ${data.shipway.awb}` : ''}</p>}
                  </div>
                </div>
              </>
            )}
            {tab === 'marketing' && (
              (m.hasUtm || m.landingPath || (s && (s.tags || []).length > 0)) ? (
                <dl className="kv">
                  {(m.hasUtm || m.landingPath) && <>
                    <dt>Source</dt><dd>{m.utmSource || '—'}{m.sourceGroup && m.sourceGroup !== m.utmSource ? ` · ${m.sourceGroup}` : ''}</dd>
                    <dt>Campaign</dt><dd style={{ whiteSpace: 'normal' }}>{m.utmCampaign || '—'}</dd>
                    <dt>Ad set</dt><dd style={{ whiteSpace: 'normal' }}>{m.utmMedium || '—'}</dd>
                    <dt>Ad</dt><dd style={{ whiteSpace: 'normal' }}>{m.utmContent || '—'}</dd>
                    {m.landingPath && <><dt>Landing page</dt><dd>{m.landingPath}</dd></>}
                    {m.device && <><dt>Device</dt><dd>{[m.device, m.inApp].filter(Boolean).join(' · ')}</dd></>}
                  </>}
                  {s && (s.tags || []).length > 0 && <><dt>Tags</dt><dd>{s.tags.join(', ')}</dd></>}
                </dl>
              ) : <p className="muted">No marketing data for this order.</p>
            )}
          </div>
        )}
        {shot && <Lightbox src={shot} onClose={() => setShot(null)} />}
        {proof && <Lightbox src={proof.src} title={proof.title} onClose={() => setProof(null)} />}
        {sheet && c && <UpdateStatusSheet order={c} conf={conf} now={now} offset={offset} show={show} onClose={() => setSheet(false)} onDone={() => { setSheet(false); window.dispatchEvent(new Event('desk-refresh')); reload(); }} />}
        {toast}
      </aside>
    </>
  );
}

// Search box that waits for a pause in typing.
// A queue page's search box. The top "Search any order" box sends people here with ?q=<order>, which fills it in.
export function useUrlSearch(onArrive) {
  const [params] = useSearchParams(); const { key } = useLocation();
  const fromUrl = params.get('q') || '';
  const [q, setQ] = useState(fromUrl);
  useEffect(() => { setQ(fromUrl); if (fromUrl && onArrive) onArrive(); }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return [q, setQ];
}

export function useDebounced(value, ms = 300) {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

export function usePager(total, limit, deps) {
  const [page, setPage] = useState(1);
  useEffect(() => setPage(1), deps); // eslint-disable-line react-hooks/exhaustive-deps
  const pages = Math.max(1, Math.ceil(total / limit));
  const node = total > limit ? (
    <div className="pager"><button className="btn ghost" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button><span>Page {page} of {pages}</span><button className="btn ghost" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</button></div>
  ) : null;
  return { page, node, setPage };
}

// Settings page: show what the WhatsApp message will look like.
// Mirrors the server's renderTemplate (backend/orders/src/lib/desk.js): one "#" on the order number, and **bold** becomes WhatsApp's *bold*.
export const DEFAULT_TEMPLATE_PREVIEW = (t) => String(t || '').replace(/#+\{order\}/g, '{order}').replace(/\{name\}/g, 'Asha').replace(/\{order\}/g, '#1500').replace(/\{items\}/g, 'Soul Journal ×1').replace(/\{amount\}/g, '999').replace(/\{balance\}/g, '999').replace(/\*{2,}([^*\n]+?)\*{2,}/g, '*$1*');
