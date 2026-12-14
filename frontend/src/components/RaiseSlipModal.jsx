import React, { useEffect, useState } from "react";
import { api } from "../api.js";
import { useToast } from "./Toast.jsx";

// Same fields as the "Help-Slip" form: Submitted By, Department, Raised To, Query,
// 1st / 2nd / 3rd Best Solution (+ optional PC Accountable and Planned Date/Time of Resolution).

// Match a typed name to a person: exact full name, else a unique first name.
// Returns { match } on success or { error } when nothing/too many match.
function resolveName(list, text, label) {
  const typed = text.trim().toLowerCase();
  const full = (d) => d.name.trim().toLowerCase();
  const exact = list.filter((d) => full(d) === typed);
  if (exact.length === 1) return { match: exact[0] };
  const partial = list.filter((d) => full(d).split(/\s+/)[0] === typed);
  if (exact.length === 0 && partial.length === 1) return { match: partial[0] };
  if (exact.length > 1 || partial.length > 1) return { error: `More than one person matches "${text.trim()}" in ${label} — type the full name` };
  return { error: `No person named "${text.trim()}" found in ${label}` };
}

export default function RaiseSlipModal({ meta, onClose, onCreated }) {
  const toast = useToast();
  const [submitterName, setSubmitterName] = useState("");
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

  // Who is submitting right now (for the Department box and to keep them out of "Raised To").
  const submitter = meta.canPickSubmitter ? resolveName(meta.doers, submitterName, "").match : meta.me;

  const submit = async (e) => {
    e.preventDefault();
    setError("");

    // Submitted By: admins type any name; everyone else is themselves.
    let submittedBy = meta.me?._id;
    if (meta.canPickSubmitter) {
      const r = resolveName(meta.doers, submitterName, "Submitted By");
      if (r.error) return setError(r.error);
      submittedBy = r.match._id;
    }

    // Can't raise to yourself, so the submitter is excluded from Raised To.
    const sameAsSubmitter = resolveName(meta.doers.filter((d) => d._id === submittedBy), raisedName, "Raised To");
    if (sameAsSubmitter.match) return setError("You can't raise a Help Slip to yourself — choose a different person in Raised To.");
    const a = resolveName(meta.doers.filter((d) => d._id !== submittedBy), raisedName, "Raised To");
    if (a.error) return setError(a.error);

    // PC Accountable is optional.
    let pcAccountable = null;
    if (pcName.trim()) {
      const p = resolveName(meta.pcDoers, pcName, "PC Accountable");
      if (p.error) return setError(p.error);
      pcAccountable = p.match._id;
    }

    setBusy(true);
    try {
      // Date + time are entered in the person's local time; send as an instant.
      const plannedResolution = date ? new Date(`${date}T${time || "18:00"}`).toISOString() : null;
      const slip = await api.createHelpSlip({
        submittedBy: submittedBy || undefined,
        raisedTo: a.match._id,
        pcAccountable,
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
          <label className="modal-field">Submitted By *
            {meta.canPickSubmitter ? (
              <>
                <input list="slip-submitter-options" value={submitterName} onChange={(e) => setSubmitterName(e.target.value)}
                  placeholder="Type a name" autoComplete="off" required />
                <datalist id="slip-submitter-options">
                  {meta.doers.map((d) => <option key={d._id} value={d.name} />)}
                </datalist>
              </>
            ) : (
              <input value={meta.me?.name || ""} disabled readOnly />
            )}
          </label>

          <label className="modal-field">Department
            <input value={submitter?.department || ""} disabled readOnly placeholder="Filled in from the Doer List" />
          </label>

          <label className="modal-field">Raised To *
            <input list="slip-raised-options" value={raisedName} onChange={(e) => setRaisedName(e.target.value)}
              placeholder="Type a name" autoComplete="off" required />
            <datalist id="slip-raised-options">
              {meta.doers.filter((d) => d._id !== submitter?._id).map((d) => <option key={d._id} value={d.name}>{d.department || ""}</option>)}
            </datalist>
          </label>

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

          <label className="modal-field">PC Accountable
            <input list="slip-pc-options" value={pcName} onChange={(e) => setPcName(e.target.value)} placeholder="Type a name (optional)" autoComplete="off" />
            <datalist id="slip-pc-options">
              {meta.pcDoers.map((d) => <option key={d._id} value={d.name} />)}
            </datalist>
          </label>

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
