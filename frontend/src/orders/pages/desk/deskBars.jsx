import React, { useState } from 'react';
import { Info, personLabel } from './deskKit.jsx';

// ---------------------------------------------------------------- the one-line bar above every queue
// stats: [[number, 'in queue', 'warn'?]]. Filter box and the "whose orders" dropdown sit on the right; the long explanation sits behind the ⓘ.
export function QueueBar({ stats = [], q, setQ, who = null, info, children }) {
  return (
    <div className="qbar">
      <span className="qbar-stats" aria-label="Queue counts">
        {stats.map(([n, label, tone], i) => <span key={label} className={`qb-s ${tone || ''}`}>{i > 0 && <i className="qb-dot" aria-hidden="true">·</i>}<b>{n}</b> {label}</span>)}
      </span>
      <span className="grow" />
      {setQ && <input type="search" className="qb-filter" placeholder="Filter this queue" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Filter this queue" />}
      {who}
      {children}
      {info && <Info label="About this queue" align="right">{info}</Info>}
    </div>
  );
}

// ---------------------------------------------------------------- floating bar for "give these orders to someone"
// Same two calls as before (give to a person / take off their person). It starts with no action chosen.
export function BulkBar({ count, people, busy, onAssign, onUnassign, onClear }) {
  const [to, setTo] = useState('');
  return (
    <div className="bulk-float" role="region" aria-label="Assign selected orders">
      <b>{count} selected</b>
      <select value={to} onChange={(e) => setTo(e.target.value)} aria-label="Assign to" disabled={busy}>
        <option value="">Assign to…</option>
        {people.map((p) => <option key={p.id} value={p.id}>{personLabel(p, people)}</option>)}
      </select>
      {to && <button type="button" className="btn" disabled={busy} onClick={() => onAssign(to)}>{busy ? 'Saving…' : 'Assign'}</button>}
      <button type="button" className="btn ghost" disabled={busy} onClick={onUnassign}>Unassign</button>
      <button type="button" className="btn ghost" disabled={busy} onClick={onClear}>Clear</button>
    </div>
  );
}
