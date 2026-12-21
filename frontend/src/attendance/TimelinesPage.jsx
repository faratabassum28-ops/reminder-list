import React, { useCallback, useEffect, useState } from "react";
import { api } from "../api.js";
import PageHeader from "../components/PageHeader.jsx";
import { useToast } from "../components/Toast.jsx";
import { Modal, Empty, DOW } from "./ui.jsx";

const ORDER = [1, 2, 3, 4, 5, 6, 0];
const daysText = (d) => (d.length === 6 && !d.includes(0) ? "Mon–Sat" : ORDER.filter((x) => d.includes(x)).map((x) => DOW[x]).join(", "));
const t12 = (t) => { const h = Number(t.slice(0, 2)); return `${h % 12 || 12}:${t.slice(3)} ${h < 12 ? "am" : "pm"}`; };

export default function TimelinesPage() {
  const toast = useToast();
  const [rows, setRows] = useState(null);
  const [edit, setEdit] = useState(null);
  const load = useCallback(() => api.att("/timelines").then(setRows).catch((e) => toast(e.message, "bad")), [toast]);
  useEffect(() => { load(); }, [load]);
  const remove = async (t) => {
    if (!window.confirm(`Delete the Timeline "${t.name}"?`)) return;
    try { await api.att(`/timelines/${t._id}`, { method: "DELETE" }); toast("Deleted", "good"); load(); } catch (e) { toast(e.message, "bad"); }
  };
  return (
    <>
      <PageHeader title="Work Timelines" subtitle="Working hours and days, set once and reused. Any day that isn't a working day is that person's weekly off." meta={<button type="button" onClick={() => setEdit({ name: "", startTime: "09:30", endTime: "18:30", workingDays: [1, 2, 3, 4, 5, 6], allowanceApplies: true })}>Add Timeline</button>} />
      {rows && rows.length === 0 && <Empty>No Timelines yet.</Empty>}
      {rows && rows.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Name</th><th>Hours</th><th>Working days</th><th>Monthly allowance</th><th className="at-num">People</th><th /></tr></thead>
            <tbody>
              {rows.map((t) => (
                <tr key={t._id}>
                  <td><b>{t.name}</b></td><td>{t12(t.startTime)} – {t12(t.endTime)}</td><td>{daysText(t.workingDays)}</td>
                  <td>{t.allowanceApplies ? <span className="badge badge-good">Applies</span> : <span className="badge badge-neutral">No allowance</span>}</td>
                  <td className="at-num">{t.members}</td>
                  <td style={{ whiteSpace: "nowrap" }}><button type="button" className="btn-ghost" onClick={() => setEdit(t)}>Edit</button> <button type="button" className="btn-ghost danger" onClick={() => remove(t)}>Delete</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="at-note">Changing a Timeline changes every day of everyone on it, including past days of a month that isn't locked. To move one person to new hours from a date, edit that person under Team Members.</p>
      {edit && <TimelineModal t={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} />}
    </>
  );
}

function TimelineModal({ t, onClose, onSaved }) {
  const [f, setF] = useState({ name: t.name, startTime: t.startTime, endTime: t.endTime, workingDays: t.workingDays, allowanceApplies: t.allowanceApplies });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const toggle = (d) => setF((p) => ({ ...p, workingDays: p.workingDays.includes(d) ? p.workingDays.filter((x) => x !== d) : [...p.workingDays, d] }));
  const save = async (e) => {
    e.preventDefault(); setBusy(true); setErr("");
    try { await api.att(t._id ? `/timelines/${t._id}` : "/timelines", { method: t._id ? "PUT" : "POST", body: JSON.stringify(f) }); onSaved(); } catch (x) { setErr(x.message); setBusy(false); }
  };
  return (
    <Modal title={t._id ? "Edit Timeline" : "Add Timeline"} onClose={onClose}>
      <form onSubmit={save}>
        <label className="modal-field">Name<input required maxLength={60} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Late Shift" /></label>
        <div className="at-row">
          <label className="modal-field">Starts<input type="time" required value={f.startTime} onChange={(e) => setF({ ...f, startTime: e.target.value })} /></label>
          <label className="modal-field">Ends<input type="time" required value={f.endTime} onChange={(e) => setF({ ...f, endTime: e.target.value })} /></label>
        </div>
        <div className="modal-field">Working days
          <div className="at-days">{ORDER.map((d) => <label key={d} className="at-check"><input type="checkbox" checked={f.workingDays.includes(d)} onChange={() => toggle(d)} /> {DOW[d]}</label>)}</div>
        </div>
        <label className="at-check" style={{ marginBottom: 6 }}><input type="checkbox" checked={f.allowanceApplies} onChange={(e) => setF({ ...f, allowanceApplies: e.target.checked })} /> Monthly allowance applies (1 Extra Holiday + 2 Short Leaves, full-time only)</label>
        {err && <p className="modal-alert">{err}</p>}
        <div className="modal-actions"><button type="button" className="btn-ghost" onClick={onClose}>Cancel</button><button type="submit" disabled={busy}>{busy ? "Saving…" : "Save"}</button></div>
      </form>
    </Modal>
  );
}
