import React, { useState } from 'react';
import { tidyName } from '../desk/deskKit.jsx';
import { api } from '../../api.js';
import { Sheet } from '../../deskUi.jsx';
import { fmtWhen } from '../../flowUi.js';
import { notifyDesk } from '../desk/shared.jsx';

// Page frame shared by the three courier-problem screens (same look as the Shopify desk).
export function CourierPage({ title, sub, actions, children }) {
  return (
    <div className="sd">
      <div className="sd-top">
        <div><h1>{title}</h1><p className="sd-sub">{sub}</p></div>
        {actions}
      </div>
      {children}
    </div>
  );
}

export const Stat = ({ label, value, tone, sub }) => <div className={`sd-stat ${tone || ''}`}><span>{label}</span><b>{value}</b>{sub && <small>{sub}</small>}</div>;

export const NOTE_PLACEHOLDER = 'What did the customer say? Anything the next person should know';
export function NoteField({ value, onChange, id = 'case-note' }) {
  return (
    <>
      <label className="sheet-label" htmlFor={id}>Notes (optional)</label>
      <textarea id={id} className="sd-text" rows={3} maxLength={500} value={value} onChange={(e) => onChange(e.target.value)} placeholder={NOTE_PLACEHOLDER} />
    </>
  );
}

// What was done so far, newest last: who, when, what they typed.
export function History({ log }) {
  const rows = (log || []).filter((e) => e.action !== 'opened');
  if (!rows.length) return null;
  return (
    <div className="cs-history">
      <b>History</b>
      {rows.map((e, i) => <p key={i}><span>{fmtWhen(e.at)} · {e.by}</span>{e.label}</p>)}
    </div>
  );
}

export const OUTCOME = {
  wants: ['Still wants it', 'good'], not_wants: ['Does not want it', 'bad'], no_response: ['No response', 'bad'], delivered: ['Delivered', 'good'], rto: ['Going back (RTO)', 'warn'], moved: ['Status changed', ''],
  accepted: ['Charge accepted', ''], reversed: ['Fully reversed', 'good'], partial: ['Partly credited', 'good'], rejected: ['Rejected', 'bad'],
};
export const OutcomeTag = ({ o }) => { const [t, tone] = OUTCOME[o] || [o, '']; return <span className={`cs-tag ${tone}`}>{t}</span>; };

// Closed cases, newest first.
export function ClosedList({ items, onOpen, extra }) {
  if (!items.length) return null;
  return (
    <details className="cs-closed">
      <summary>Recently closed <b>{items.length}</b></summary>
      <div className="tablewrap"><table className="sd-table">
        <thead><tr><th>Order</th><th>Customer</th><th>Result</th><th>Closed</th><th>By</th><th>Notes</th>{extra && <th className="num">{extra.label}</th>}</tr></thead>
        <tbody>{items.map((o) => (
          <tr key={o.case.id} className={o.orderId ? 'click' : ''} onClick={() => o.orderId && onOpen && onOpen(o.orderId)}>
            <td><b>{o.orderName}</b></td><td>{tidyName(o.name) || '—'}</td><td><OutcomeTag o={o.case.resolution.outcome} /></td>
            <td>{fmtWhen(o.case.resolution.at)}</td><td>{o.case.resolution.by}</td><td className="wrap">{o.case.resolution.note || <span className="muted">—</span>}</td>
            {extra && <td className="num">{extra.get(o)}</td>}
          </tr>))}</tbody>
      </table></div>
    </details>
  );
}

// What was inside the returned parcel? The three answers the Inventory page counts.
export const RTO_RESULTS = [
  ['fine', 'Received - fine', 'Product is fine. It goes back on the shelf.', 'good'],
  ['damaged', 'Product damaged', 'Came back broken or unusable. It is kept out of stock.', 'bad'],
  ['wrong', 'Wrong product', 'A different product came back. It is kept out of stock until sorted.', 'violet'],
];
export const RTO_RESULT_TONE = { fine: 'good', damaged: 'bad', wrong: 'violet' };
export const rtoResultLabel = (r) => (RTO_RESULTS.find((x) => x[0] === r) || [])[1] || 'Received, not verified';

// Check a returned parcel in. o: { orderId, orderName, name, awb, check: { result, by, at, note } | null }. Used by RTO & Returns and Inventory.
export function RtoCheckSheet({ o, onClose, onDone, show }) {
  const cur = o.check && o.check.result ? o.check.result : '';
  const had = !!(o.check || o.received);
  const [pick, setPick] = useState(cur); const [note, setNote] = useState(''); const [busy, setBusy] = useState(false);
  const save = async (result) => {
    setBusy(true);
    try {
      await api.post(`/desk/inventory/${o.orderId}/check`, { result, note });
      notifyDesk();
      show(result ? `${o.orderName}: ${rtoResultLabel(result).toLowerCase()}.` : `${o.orderName}: check-in removed.`);
      onDone();
    } catch (e) { show(e.message, 'err'); } finally { setBusy(false); }
  };
  return (
    <Sheet title={`${had ? 'Change check-in' : 'Check in returned parcel'} · ${o.orderName}`} onClose={onClose}>
      <p className="muted">{tidyName(o.name) || 'No name'} · AWB {o.awb || '—'}</p>
      <p>Open the parcel. What came back?</p>
      <div className="inv-picks" role="radiogroup" aria-label="What came back">
        {RTO_RESULTS.map(([k, label, hint, tone]) => (
          <button key={k} type="button" role="radio" aria-checked={pick === k} className={`inv-pick ${tone} ${pick === k ? 'on' : ''}`} onClick={() => setPick(k)}>
            <b>{label}</b><span>{hint}</span>
          </button>))}
      </div>
      <NoteField value={note} onChange={setNote} id="rto-check-note" />
      <button className="btn big good" disabled={busy || !pick} onClick={() => save(pick)}>{pick ? `Save: ${rtoResultLabel(pick)}` : 'Pick what came back'}</button>
      {had && <button className="link" style={{ marginTop: 10 }} disabled={busy} onClick={() => save(null)}>Remove this check-in (back to “not received”)</button>}
    </Sheet>
  );
}
