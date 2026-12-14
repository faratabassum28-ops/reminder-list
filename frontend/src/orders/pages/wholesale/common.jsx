import React, { useEffect, useState } from 'react';
import { api, useApi } from '../../api.js';
import { useToast } from '../../deskUi.jsx';
import { notifyDesk } from '../desk/shared.jsx';

// The four Dispatch-queue steps, in order, under the names a team sees by default.
export const STEPS = [['slip', 'Generate label'], ['manifest', 'Create manifest'], ['packed', 'Pack Orders'], ['handover', 'Handover Orders']];
export const stepName = (k) => (STEPS.find((s) => s[0] === k) || [k, k])[1];

const KEY_CLASS = { new: 'Pending', incomplete: 'Pending', queue: 'In', hold: 'Pending', dispatched: 'In', delivered: 'Delivered', cancelled: 'Cancelled' };
export function StatusPill({ status }) {
  if (!status) return null;
  const text = status.key === 'queue' && status.step ? `Dispatch · ${stepName(status.step)}` : status.label;
  return <span className={`tag ${KEY_CLASS[status.key] || ''}`}>{text}</span>;
}

// PI column: a link when the sheet holds one, otherwise the file name typed there.
export function PiCell({ value }) {
  if (!value) return <span className="muted">—</span>;
  return /^https?:\/\//i.test(value) ? <a href={value} target="_blank" rel="noreferrer">Open PI</a> : <span title="File name written in the sheet">{value}</span>;
}

// "Sheet checked N min ago" + the Refresh button. New data tells every open screen to reload (the same 'data-updated' event the other workspaces use).
export function SyncBar() {
  const { data, reload } = useApi('/wholesale/sync');
  const [busy, setBusy] = useState(false);
  const [toast, show] = useToast();
  useEffect(() => { const t = setInterval(reload, 60000); return () => clearInterval(t); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const last = data && data.last;
  const mins = last ? Math.max(0, Math.round((Date.now() - new Date(last.at).getTime()) / 60000)) : null;
  const ago = mins == null ? '' : mins < 1 ? 'just now' : mins < 60 ? `${mins} min ago` : `${Math.round(mins / 60)} h ago`;
  const go = async () => {
    setBusy(true);
    try {
      const r = await api.post('/wholesale/sync');
      notifyDesk(); window.dispatchEvent(new Event('data-updated')); reload();
      show(r.queuedNow ? `${r.queuedNow} new order${r.queuedNow === 1 ? '' : 's'} added to the Dispatch queue.` : 'Sheet checked. Nothing new for the Dispatch queue.');
    } catch (e) { show(e.message, 'err'); } finally { setBusy(false); }
  };
  return (
    <div className="wh-sync">
      <span className="muted" style={last && !last.ok ? { color: '#b42318' } : undefined}>
        {!last ? 'Sheet not read yet' : last.ok ? `Sheet checked ${ago}` : `Last check failed ${ago}: ${last.error}`}
      </span>
      <button type="button" className="btn ghost" onClick={go} disabled={busy}>{busy ? 'Reading the sheet…' : 'Refresh from sheet'}</button>
      {toast}
    </div>
  );
}
