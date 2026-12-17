import React, { useEffect, useState } from "react";
import { api } from "../api.js";
import { useToast } from "./Toast.jsx";

// Same fields as the "Help-Slip" form: Submitted By, Department, Raised To, Query,
// 1st / 2nd / 3rd Best Solution (+ optional PC Accountable and Planned Date/Time of Resolution).

// Help Slips can be raised to these people only.
const RAISED_TO = ["Mehakleen", "Nitin"];
// Always offered as PC Accountable, even if not in the Doer List.
const ALWAYS_PC = ["Dolly"];
const OTHER = "__other__";

// The list plus any "always" name that isn't already in it (matched on full or first name).
function withNames(list, extra) {
  const names = list.map((d) => d.name);
  const has = (n) => names.some((x) => x.trim().toLowerCase().split(/\s+/)[0] === n.toLowerCase());
  return [...new Set([...names, ...extra.filter((n) => !has(n))])].sort((a, b) => a.localeCompare(b));
}

// Drop-down of names. Unless `only` is set, "Other" lets anyone else be typed.
function NameSelect({ label, names, value, onChange, required, only }) {
  const [typing, setTyping] = useState(Boolean(value) && !names.includes(value));
  return (
    <div className="modal-field">
      <label className="modal-field" style={{ marginBottom: 0 }}>{label}
        <select value={typing ? OTHER : value} required={required && !typing}
          onChange={(e) => { const v = e.target.value; setTyping(v === OTHER); onChange(v === OTHER ? "" : v); }}>
          <option value="">{required ? "Select a name" : "Select a name (optional)"}</option>
          {names.map((n) => <option key={n} value={n}>{n}</option>)}
          {!only && <option value={OTHER}>Other (type a name)</option>}
        </select>
      </label>
      {typing && (
        <input value={value} onChange={(e) => onChange(e.target.value)} aria-label={`${label}: type a name`}
          placeholder="Type any name" maxLength={200} autoComplete="off" required={required} autoFocus />
      )}
    </div>
  );
}

export default function RaiseSlipModal({ meta, onClose, onCreated }) {
  const toast = useToast();
  const [submitterName, setSubmitterName] = useState(meta.me?.name || "");
  const [department, setDepartment] = useState("");
  const [raisedName, setRaisedName] = useState("");
  const [query, setQuery] = useState("");
  const [sol1, setSol1] = useState("");
  const [sol2, setSol2] = useState("");
  const [sol3, setSol3] = useState("");
  const [pcName, setPcName] = useState("");
  const [date, setDate] = useState("");
  const [time, setTime] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const onKey = (e) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // Department of the typed submitter, if they are in the Doer List. It can be typed over.
  const listed = meta.doers.find((d) => d.name.trim().toLowerCase() === submitterName.trim().toLowerCase());

  const submit = async (e) => {
    e.preventDefault();
    setError("");

    setBusy(true);
    try {
      // Date + time are entered in the person's local time; send as an instant.
      const plannedResolution = date ? new Date(`${date}T${time || "18:00"}`).toISOString() : null;
      const slip = await api.createHelpSlip({
        submittedByName: submitterName,
        department: department || listed?.department || "",
        raisedToName: raisedName,
        pcAccountableName: pcName,
        query,
        solution1: sol1,
        solution2: sol2,
        solution3: sol3,
        plannedResolution,
      });
      toast(`Help Slip #${slip.slipNo} raised to ${slip.raisedTo?.name}`, "good");
      onCreated(slip);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label="New Help Slip">
        <div className="modal-head">
          <div>
            <h3>New Help Slip</h3>
            <p className="modal-sub">Only the person you raise it to (and admins) will see it. It is also posted to the #help-slip Slack channel.</p>
          </div>
          <button type="button" className="modal-x" onClick={onClose} aria-label="Close">×</button>
        </div>

        <form onSubmit={submit}>
          <NameSelect label="Raised By *" names={withNames(meta.doers, [])} value={submitterName} onChange={setSubmitterName} required />

          <label className="modal-field">Department
            <input value={department} onChange={(e) => setDepartment(e.target.value)} maxLength={200}
              placeholder={listed?.department || "Type a department (optional)"} />
          </label>

          <NameSelect label="Raised To *" names={RAISED_TO} value={raisedName} onChange={setRaisedName} required only />

          <label className="modal-field">Query *
            <textarea rows={4} value={query} onChange={(e) => setQuery(e.target.value)} maxLength={4000}
              placeholder="What do you need help with?" required />
          </label>

          <label className="modal-field">1st Best Solution
            <input value={sol1} onChange={(e) => setSol1(e.target.value)} maxLength={1000} placeholder="Your best idea to fix it (optional)" />
          </label>
          <label className="modal-field">2nd Best Solution
            <input value={sol2} onChange={(e) => setSol2(e.target.value)} maxLength={1000} placeholder="Optional" />
          </label>
          <label className="modal-field">3rd Best Solution
            <input value={sol3} onChange={(e) => setSol3(e.target.value)} maxLength={1000} placeholder="Optional" />
          </label>

          <NameSelect label="PC Accountable" names={withNames(meta.pcDoers, ALWAYS_PC)} value={pcName} onChange={setPcName} />

          <div className="ticket-when">
            <label className="modal-field">Planned Date Of Resolution
              <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
            </label>
            <label className="modal-field">Time
              <input type="time" value={time} onChange={(e) => setTime(e.target.value)} disabled={!date} />
            </label>
          </div>

          {error && <p className="error">{error}</p>}
          <div className="modal-actions">
            <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
            <button type="submit" className="btn-slip" disabled={busy}>{busy ? "Submitting…" : "Submit Help Slip"}</button>
          </div>
        </form>
      </div>
    </div>
  );
}
