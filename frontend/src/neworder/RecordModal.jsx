import React, { useEffect, useState } from "react";
import { noApi, fmtDate, fromInput } from "./api.js";
import { useToast } from "../components/Toast.jsx";

// One person in one workflow: what to do now, and everything logged so far.
export default function RecordModal({ id, pipelines, onClose, onChanged, onOpen }) {
  const toast = useToast();
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [next, setNext] = useState("");
  const [note, setNote] = useState("");
  const [checks, setChecks] = useState([]);
  const [busy, setBusy] = useState(false);
  const [join, setJoin] = useState("");
  const [sheet, setSheet] = useState(null);

  const load = () => noApi.get(`/records/${id}`).then((d) => { setData(d); setStatus(""); setNext(""); setNote(""); setChecks(d.record.checks || []); }).catch((e) => setError(e.message));
  useEffect(() => { setData(null); setSheet(null); setError(""); load(); }, [id]);
  useEffect(() => {
    const esc = (e) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClose]);

  const rec = data?.record;
  const p = rec && pipelines.find((x) => x.id === rec.pipeline);
  const step = p?.steps.find((s) => s.key === rec.step);
  const stepName = (key) => p?.steps.find((s) => s.key === key)?.name || key;

  const run = async (fn, msg) => {
    setBusy(true); setError("");
    try { const r = await fn(); toast(typeof msg === "function" ? msg(r) : msg, "good"); onChanged(); await load(); }
    catch (e) { setError(e.message); }
    finally { setBusy(false); }
  };
  const save = (e) => {
    e.preventDefault();
    run(() => noApi.post(`/records/${id}/log`, { stepKey: rec.step, status, next: fromInput(next), note, checks }),
      (r) => (r.created ? `Saved. ${r.created.code} created in ${pipelines.find((x) => x.id === r.created.pipeline)?.name}` : "Saved"));
  };
  const start = (pid) => run(() => noApi.post(`/records/${id}/start`, { pipeline: pid, anchor: fromInput(join) }), (r) => `${r.code} started`);

  return (
    <div className="modal-scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal no-modal" role="dialog" aria-modal="true" aria-label="Record">
        <div className="modal-head">
          <div>
            <h3>{rec ? rec.name || "(no name)" : "Loading…"}</h3>
            {rec && <p className="modal-sub">{rec.code} · {p.name} · booked {fmtDate(rec.ts)}</p>}
          </div>
          <button type="button" className="modal-x" onClick={onClose} aria-label="Close">×</button>
        </div>
        {error && <p className="error">{error}</p>}
        {rec && (
          <>
            <dl className="no-facts">
              <div><dt>Phone</dt><dd><a href={`tel:${rec.phone}`}>{rec.phone}</a> · <a href={`https://wa.me/${rec.phone.length === 10 ? "91" : ""}${rec.phone}`} target="_blank" rel="noreferrer">WhatsApp</a></dd></div>
              <div><dt>Email</dt><dd>{rec.email || "—"}</dd></div>
              <div><dt>Program</dt><dd>{rec.program || "—"}</dd></div>
              <div><dt>Amount</dt><dd>₹{Number(rec.amount || 0).toLocaleString("en-IN")}{rec.paidThrough ? ` · ${rec.paidThrough}` : ""}</dd></div>
              {rec.referredBy && <div><dt>Referred by</dt><dd>{rec.referredBy}</dd></div>}
              {rec.screenshot && <div><dt>Screenshot</dt><dd><a href={rec.screenshot} target="_blank" rel="noreferrer">Open</a></dd></div>}
              {rec.notes && <div><dt>Notes</dt><dd>{rec.notes}</dd></div>}
            </dl>

            {rec.state !== "open" ? (
              <p className="no-closed">Closed ({rec.state}) on {fmtDate(rec.closedAt)}.</p>
            ) : (
              <form onSubmit={save} className="no-now">
                <h4>{step.name}</h4>
                <p className={"no-due" + (new Date(rec.due) < new Date() ? " late" : "")}>Due {fmtDate(rec.due)}</p>
                {!!step.checks?.length && (
                  <div className="no-checks">
                    {step.checks.map((c) => (
                      <label key={c}><input type="checkbox" checked={checks.includes(c)} onChange={() => setChecks(checks.includes(c) ? checks.filter((x) => x !== c) : [...checks, c])} /> {c}</label>
                    ))}
                  </div>
                )}
                {step.kind === "call" && (
                  <>
                    <div className="modal-field">Status
                      <div className="no-seg">{step.statuses.map((s) => <button type="button" key={s} aria-pressed={status === s} onClick={() => setStatus(s)}>{s}</button>)}</div>
                    </div>
                    {status === "Call Again" && <label className="modal-field">Next follow-up (leave blank for the normal timing)<input type="datetime-local" value={next} onChange={(e) => setNext(e.target.value)} /></label>}
                  </>
                )}
                <label className="modal-field">Note<textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} /></label>
                {data.canLog ? (
                  <div className="modal-actions"><button type="submit" disabled={busy || (step.kind === "call" && !status)}>{step.kind === "handoff" ? `Move to ${pipelines.find((x) => x.id === step.moveTo)?.name}` : step.kind === "verify" ? "Mark done" : "Save"}</button></div>
                ) : <p className="modal-alert">This step is assigned to someone else.</p>}
              </form>
            )}

            {!["due", "old", "batch", "verify"].includes(rec.pipeline) && (
              <div className="no-start">
                <span>Start:</span>
                <button type="button" className="btn-ghost" disabled={busy} onClick={() => start("due")}>Due payment</button>
                <button type="button" className="btn-ghost" disabled={busy} onClick={() => start("old")}>Old payment</button>
                <input type="date" value={join} onChange={(e) => setJoin(e.target.value)} aria-label="Date the student wants to join" />
                <button type="button" className="btn-ghost" disabled={busy || !join} onClick={() => start("batch")}>Batch shifting</button>
              </div>
            )}

            {!!data.related.length && (
              <p className="no-related">Also in: {data.related.map((r) => (
                <button type="button" key={r._id} className="link-btn" onClick={() => onOpen(r._id)}>{pipelines.find((x) => x.id === r.pipeline)?.name} ({r.code}, {r.state})</button>
              ))}</p>
            )}

            <h4>Google Sheet records</h4>
            {!sheet && <button type="button" className="btn-ghost" onClick={() => noApi.get(`/records/${id}/sheet`).then(setSheet).catch((e) => setError(e.message))}>Show all sheet rows</button>}
            {sheet && !sheet.length && <p className="muted">No sheet rows found for this person.</p>}
            {sheet?.map((s) => (
              <details key={`${s.tab}:${s.row}`}>
                <summary>{s.tab} · row {s.row}</summary>
                <dl className="no-facts">
                  {s.fields.map(([k, v], i) => (
                    <div key={i}><dt>{k}</dt><dd>{typeof v === "string" && /^\d{4}-\d\d-\d\dT/.test(v) ? fmtDate(v) : String(v)}</dd></div>
                  ))}
                </dl>
              </details>
            ))}

            <h4>History</h4>
            {!rec.log.length && <p className="muted">Nothing logged yet.</p>}
            <ul className="no-log">
              {[...rec.log].reverse().map((l, i) => (
                <li key={i}>
                  <b>{l.status}</b> · {stepName(l.step)}
                  <span>{fmtDate(l.at)} by {l.by || "—"}{l.next ? ` · next ${fmtDate(l.next)}` : ""}</span>
                  {l.note && <em>{l.note}</em>}
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </div>
  );
}
