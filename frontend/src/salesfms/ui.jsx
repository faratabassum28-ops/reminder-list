import React, { useState } from "react";
import { wa, waText, needsWhen } from "./leadUtils.js";

// A row of KPI tiles: [label, value, tone?, hint?]
export function Stats({ items }) {
  return (
    <div className="kpis">
      {items.map(([label, value, tone, hint]) => (
        <div className={"kpi" + (tone ? " kpi-" + tone : "")} key={label}>
          <div className="kpi-label">{label}</div>
          <div className="kpi-value">{value}</div>
          {hint && <div className="kpi-hint">{hint}</div>}
        </div>
      ))}
    </div>
  );
}

// label — progress bar — number
export const Bar = ({ label, v, max, tone = "accent", extra = "" }) => (
  <div className="ld-bar">
    <span className="ld-bar-label">{label}</span>
    <div className="ld-track"><i className={"ld-fill-" + tone} style={{ width: (max ? Math.min(100, (v / max) * 100) : 0) + "%" }} /></div>
    <span className="ld-bar-num">{v}{extra}</span>
  </div>
);

export const Panel = ({ title, actions, children, className = "" }) => (
  <section className={"ld-panel " + className}>
    {(title || actions) && (
      <div className="ld-panel-head">
        <h3>{title}</h3>
        {actions}
      </div>
    )}
    {children}
  </section>
);

export const Pill = ({ s, children }) => <span className={"ld-pill ld-pill-" + s}>{children}</span>;
export const Empty = ({ children }) => <div className="ld-empty">{children}</div>;

// "Update status" dialog: pick the outcome, add a note, schedule a callback.
export function UpdateModal({ m, cfg, leads, admin, onSave, onClose }) {
  const l = leads.find((x) => x._id === m.l._id) || m.l;
  const set = m.set || "fus", n = m.n, f = (l[set] || [])[n - 1] || {};
  const [status, setStatus] = useState(m.preset || f.status || "");
  const [note, setNote] = useState(f.note || "");
  const [cb, setCb] = useState(f.callbackAt ? toLocalInput(f.callbackAt) : "");
  const [level, setLevel] = useState(l.level || "");
  const [profession, setProfession] = useState(l.profession || "");
  const [city, setCity] = useState(l.city || "");
  const [saving, setSaving] = useState(false);
  const askWhen = needsWhen(status); // Call Later / Callback: the date AND time of the next call is compulsory
  const whenOk = !askWhen || (!!cb && !isNaN(new Date(cb)));
  const professions = [...new Set(leads.map((x) => (x.profession || "").trim()).filter((v) => v && !/^(n\/?a|na)$/i.test(v)))].slice(0, 400);
  const history = (l[set] || []).map((x, i) => ({ x, i })).filter(({ x }) => x.note);
  // browser-local time -> absolute time, so the server never has to guess the zone
  const submit = async () => {
    setSaving(true);
    try { await onSave({ status, note, level, profession, city, callbackAt: askWhen && cb ? new Date(cb).toISOString() : "" }); }
    finally { setSaving(false); }
  };
  return (
    <div className="modal-scrim" onClick={onClose}>
      <div className="modal ld-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div>
            <h3>{l.name}</h3>
            <p className="modal-sub">{admin ? `Follow-up ${n}` : `Call ${n}`}{set === "fus" || !set ? "" : ` · Day ${set[1]} attendee`}</p>
          </div>
          <button type="button" className="modal-x" onClick={onClose} aria-label="Close">×</button>
        </div>
        <div className="ld-actions">
          <a className="ld-btn ld-btn-solid" href={"tel:" + l.phone}>📞 {l.phone || "Call"}</a>
          <a className="ld-btn" href={wa(l.phone, waText(l, cfg))} target="_blank" rel="noreferrer">💬 WhatsApp</a>
        </div>
        <div className="card-label" style={{ marginTop: 14 }}>How did the call go?</div>
        <div className="ld-chips" style={{ marginTop: 8 }}>
          {cfg.statuses.map((s) => <button key={s} type="button" className={"ld-chip" + (status === s ? " on" : "")} onClick={() => setStatus(s)}>{s}</button>)}
        </div>
        {askWhen && (
          <label className="modal-field">Call again on (date and time) <b style={{ color: "#dc2626" }}>*</b>
            <input type="datetime-local" required value={cb} min={toLocalInput(new Date())} onChange={(e) => setCb(e.target.value)} aria-invalid={!cb} />
            {!cb && <span className="ld-small" style={{ color: "#dc2626" }}>Pick the date and the time — it is compulsory for {status}.</span>}
          </label>
        )}
        <div className="card-label">About this person <span className="ld-small">(saved to the sales sheet)</span></div>
        <div className="ld-trio">
          <label className="modal-field">Interest
            <input list="ld-levels" value={level} onChange={(e) => setLevel(e.target.value)} placeholder="Hot / Warm / Cold" />
            <datalist id="ld-levels"><option>Hot</option><option>Warm</option><option>Cold</option><option>N/A</option></datalist></label>
          <label className="modal-field">Profession
            <input list="ld-profs" value={profession} onChange={(e) => setProfession(e.target.value)} placeholder="e.g. Teacher" />
            <datalist id="ld-profs">{professions.map((p) => <option key={p} value={p} />)}</datalist></label>
          <label className="modal-field">City<input value={city} onChange={(e) => setCity(e.target.value)} placeholder="e.g. Pune" /></label>
        </div>
        <label className="modal-field">Note<textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="What did the lead say?" /></label>
        {history.length > 0 && (
          <div className="ld-history">
            <div className="card-label">Earlier notes</div>
            {history.map(({ x, i }) => <div key={i}><b>FU{i + 1}{x.status ? ` · ${x.status}` : ""}</b> — {x.note}</div>)}
          </div>
        )}
        <div className="modal-actions">
          <button type="button" className="ld-btn" onClick={onClose}>Cancel</button>
          <button type="button" className="ld-btn ld-btn-solid" disabled={!status || !whenOk || saving} onClick={submit}>{saving ? "Saving…" : "Save update"}</button>
        </div>
      </div>
    </div>
  );
}

// ISO date -> value for <input type="datetime-local"> in the browser's own time zone
function toLocalInput(d) {
  const x = new Date(d);
  const p = (v) => String(v).padStart(2, "0");
  return `${x.getFullYear()}-${p(x.getMonth() + 1)}-${p(x.getDate())}T${p(x.getHours())}:${p(x.getMinutes())}`;
}

// Red / yellow / green key — the same colours on every follow-up screen
export function TrafficLegend({ counts }) {
  const rows = [["red", "Overdue", "past its time, not called yet"], ["yellow", "Due today", "due now or later today"], ["green", "On track", "called on time, or due later"]];
  return (
    <div className="tl-legend" role="group" aria-label="What the colours mean">
      {rows.map(([k, label, hint]) => <span key={k} className={"tl-key tl-" + k} title={hint}><i />{label}{counts && counts[k] != null && <b>{counts[k]}</b>}<small>{hint}</small></span>)}
    </div>
  );
}
