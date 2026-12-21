import React, { useCallback, useEffect, useState } from "react";
import { api } from "../api.js";
import PageHeader from "../components/PageHeader.jsx";
import { useToast } from "../components/Toast.jsx";
import { useAtt, Modal, Empty, dayLabel } from "./ui.jsx";

export default function HolidaysPage() {
  const { me } = useAtt();
  const toast = useToast();
  const admin = me.roles.admin;
  const [year, setYear] = useState(me.today.slice(0, 4));
  const [rows, setRows] = useState(null);
  const [edit, setEdit] = useState(null); // holiday object or {} for a new one
  const load = useCallback(() => api.att(`/holidays?year=${year}`).then(setRows).catch((e) => toast(e.message, "bad")), [year, toast]);
  useEffect(() => { setRows(null); load(); }, [load]);

  const remove = async (h) => {
    if (!window.confirm(`Remove "${h.name}" (${dayLabel(h.date)})?`)) return;
    try { await api.att(`/holidays/${h._id}`, { method: "DELETE" }); toast("Removed", "good"); load(); } catch (e) { toast(e.message, "bad"); }
  };
  return (
    <>
      <PageHeader title="Company Holidays" subtitle="Paid days off for everyone, or for chosen departments. They never use anyone's Extra Holiday." meta={admin && <button type="button" onClick={() => setEdit({})}>Add holidays</button>} />
      <div className="at-bar">
        <div className="at-monthnav">
          <button type="button" className="btn-ghost" onClick={() => setYear(String(Number(year) - 1))}>‹</button>
          <strong>{year}</strong>
          <button type="button" className="btn-ghost" onClick={() => setYear(String(Number(year) + 1))}>›</button>
        </div>
      </div>
      {rows && rows.length === 0 && <Empty>No holidays added for {year}.</Empty>}
      {rows && rows.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Date</th><th>Holiday</th><th>Type</th><th>Applies to</th>{admin && <th />}</tr></thead>
            <tbody>
              {rows.map((h) => (
                <tr key={h._id}>
                  <td>{dayLabel(h.date)}</td><td>{h.name}</td><td>{h.type === "half" ? "Half day" : "Full day"}</td>
                  <td>{h.appliesTo.length ? h.appliesTo.join(", ") : "Everyone"}</td>
                  {admin && <td style={{ whiteSpace: "nowrap" }}><button type="button" className="btn-ghost" onClick={() => setEdit(h)}>Edit</button> <button type="button" className="btn-ghost danger" onClick={() => remove(h)}>Remove</button></td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {edit && <HolidayModal h={edit} departments={me.settings.departments} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} />}
    </>
  );
}

function HolidayModal({ h, departments, onClose, onSaved }) {
  const [f, setF] = useState({ appliesTo: h.appliesTo || [] });
  const blank = { date: "", name: "", type: "full" };
  const [items, setItems] = useState([h._id ? { date: h.date, name: h.name, type: h.type } : blank]);
  const setItem = (i, patch) => setItems((p) => p.map((r, n) => (n === i ? { ...r, ...patch } : r)));
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const save = async (e) => {
    e.preventDefault(); setBusy(true); setErr("");
    try {
      if (h._id) await api.att(`/holidays/${h._id}`, { method: "PUT", body: JSON.stringify({ ...items[0], ...f }) });
      else {
        const r = await api.att("/holidays/bulk", { method: "POST", body: JSON.stringify({ items, ...f }) });
        toast(`${r.added} added${r.skipped ? `, ${r.skipped} already on the calendar` : ""}`, "good");
      }
      onSaved();
    } catch (x) { setErr(x.message); setBusy(false); }
  };
  const toggle = (d) => setF((p) => ({ ...p, appliesTo: p.appliesTo.includes(d) ? p.appliesTo.filter((x) => x !== d) : [...p.appliesTo, d] }));
  return (
    <Modal title={h._id ? "Edit holiday" : "Add holidays"} onClose={onClose} wide>
      <form onSubmit={save}>
        {items.map((r, i) => (
          <div className="at-row" key={i}>
            <label className="modal-field">Date<input type="date" required value={r.date} onChange={(e) => setItem(i, { date: e.target.value })} /></label>
            <label className="modal-field">Name<input required maxLength={80} value={r.name} onChange={(e) => setItem(i, { name: e.target.value })} placeholder="Diwali" /></label>
            <label className="modal-field">Type
              <select value={r.type} onChange={(e) => setItem(i, { type: e.target.value })}><option value="full">Full day</option><option value="half">Half day</option></select>
            </label>
            {items.length > 1 && <button type="button" className="btn-ghost danger" onClick={() => setItems(items.filter((_, n) => n !== i))}>Remove</button>}
          </div>
        ))}
        {!h._id && <button type="button" className="btn-ghost" onClick={() => setItems([...items, blank])}>Add another date</button>}
        <div className="modal-field">Applies to (tick none for everyone)
          <div className="at-days">{departments.map((d) => <label key={d} className="at-check"><input type="checkbox" checked={f.appliesTo.includes(d)} onChange={() => toggle(d)} /> {d}</label>)}</div>
        </div>
        {err && <p className="modal-alert">{err}</p>}
        <div className="modal-actions"><button type="button" className="btn-ghost" onClick={onClose}>Cancel</button><button type="submit" disabled={busy}>{busy ? "Saving…" : "Save"}</button></div>
      </form>
    </Modal>
  );
}
