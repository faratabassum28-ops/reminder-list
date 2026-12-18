import React, { useState } from "react";
import { accessSummary } from "./appAccess.js";

// "Give Naina the same apps and roles as Harpreet". Caller names are NOT copied: they identify one person's leads.
export default function CopyAccessModal({ target, sources, onClose, onApply }) {
  const [sourceId, setSourceId] = useState("");
  const [busy, setBusy] = useState(false);
  const src = sources.find((u) => u._id === sourceId);
  const apply = async () => { setBusy(true); try { await onApply(src); onClose(); } catch { setBusy(false); } };
  return (
    <div className="modal-scrim" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="modal acc-modal" role="dialog" aria-label={`Copy access to ${target.name}`}>
        <div className="modal-head">
          <div><h3>Copy access to {target.name}</h3><p className="modal-sub">Give {target.name} the same apps and roles as someone already doing the job.</p></div>
          <button type="button" className="modal-x" onClick={onClose} aria-label="Close">×</button>
        </div>
        <label className="modal-field">Copy from
          <select value={sourceId} onChange={(e) => setSourceId(e.target.value)}>
            <option value="">Pick a person…</option>
            {sources.map((u) => <option key={u._id} value={u._id}>{u.name}</option>)}
          </select>
        </label>
        {src && (
          <div className="acc-preview">
            <strong>{target.name} will have exactly:</strong>
            <ul>{(accessSummary(src).length ? accessSummary(src) : ["No assignable apps"]).map((l) => <li key={l}>{l}</li>)}</ul>
            <small>Plus Help Tickets and Help Slip (on for all). This replaces {target.name}'s current app access.</small>
          </div>
        )}
        <p className="acc-hint" style={{ marginTop: 10 }}>Caller names are not copied — set {target.name}'s own caller name in the Lead FMS / Sales FMS tab.</p>
        <div className="modal-actions">
          <button type="button" className="btn-ghost" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="button" onClick={apply} disabled={busy || !src}>{busy ? "Copying…" : `Give ${target.name} this access`}</button>
        </div>
      </div>
    </div>
  );
}
