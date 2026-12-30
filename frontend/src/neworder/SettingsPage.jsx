import React, { useEffect, useState } from "react";
import { noApi, fmtDate, toDay, fromInput } from "./api.js";
import { useToast } from "../components/Toast.jsx";
import PageLoader from "../components/PageLoader.jsx";

export default function SettingsPage({ pipelines }) {
  const toast = useToast();
  const [s, setS] = useState(null);
  const [key, setKey] = useState("");
  const [holidays, setHolidays] = useState("");
  const [error, setError] = useState("");
  const load = () => noApi.get("/settings").then((d) => { setS(d); setHolidays(d.holidays.join("\n")); }).catch((e) => setError(e.message));
  useEffect(() => { load(); }, []);
  if (!s) return error ? <p className="error">{error}</p> : <PageLoader />;

  const save = async (body, msg = "Saved") => {
    setError("");
    try { await noApi.put("/settings", body); toast(msg, "good"); load(); } catch (e) { setError(e.message); }
  };
  const syncNow = async () => {
    setError("");
    try { const r = await noApi.post("/sync"); toast(r.off ? "Add the link and key first" : `${r.added ?? 0} new booking(s)`, "good"); }
    catch (e) { setError(e.message); }
    load();
  };
  const toggle = (k, id) => {
    const cur = s.doers[k] || [];
    const doers = { ...s.doers, [k]: cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id] };
    setS({ ...s, doers });
  };

  return (
    <>
      <div className="page-header"><div><h1>Settings</h1><p className="muted">Admins only</p></div></div>
      {error && <p className="error">{error}</p>}

      <section className="no-box">
        <h3>New bookings</h3>
        <p className="muted">Paste the same web app link and secret key that Lead FMS uses for the “New Order FMS” sheet.</p>
        <label className="modal-field">Web app link<input value={s.bookingUrl} onChange={(e) => setS({ ...s, bookingUrl: e.target.value })} placeholder="https://script.google.com/macros/s/…/exec" /></label>
        <label className="modal-field">Secret key{s.hasKey ? " (saved; type only to replace)" : ""}<input type="password" value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off" /></label>
        <label className="modal-field">Take bookings made from<input type="date" value={toDay(s.bookingFrom)} onChange={(e) => setS({ ...s, bookingFrom: fromInput(e.target.value) || "" })} /></label>
        <label className="no-inline"><input type="checkbox" checked={s.autoAccountability} onChange={(e) => setS({ ...s, autoAccountability: e.target.checked })} /> Also start Accountability Calls for every new booking</label>
        <p className="muted">{s.sync ? (s.sync.ok ? `Last checked ${fmtDate(s.sync.at)} · ${s.sync.added} added` : `Last check failed ${fmtDate(s.sync.at)}: ${s.sync.error}`) : "Not checked yet."}</p>
        <div className="modal-actions">
          <button type="button" className="btn-ghost" onClick={syncNow}>Check now</button>
          <button type="button" onClick={() => { save({ bookingUrl: s.bookingUrl, bookingKey: key, bookingFrom: s.bookingFrom, autoAccountability: s.autoAccountability }); setKey(""); }}>Save</button>
        </div>
      </section>

      <section className="no-box">
        <h3>Who does each step</h3>
        <p className="muted">Nobody ticked means anyone with this app can do it. Only people given New Order FMS are listed.</p>
        {pipelines.map((p) => (
          <details key={p.id}>
            <summary>{p.name}</summary>
            {p.steps.map((st) => (
              <div key={st.key} className="no-doer">
                <span>{st.name}</span>
                <div className="no-seg">{s.people.map((u) => <button type="button" key={u.id} aria-pressed={(s.doers[`${p.id}:${st.key}`] || []).includes(u.id)} onClick={() => toggle(`${p.id}:${st.key}`, u.id)}>{u.name}</button>)}</div>
              </div>
            ))}
          </details>
        ))}
        <div className="modal-actions"><button type="button" onClick={() => save({ doers: s.doers })}>Save doers</button></div>
      </section>

      <section className="no-box">
        <h3>Holidays</h3>
        <p className="muted">One date per line, like 2027-01-26. Sundays are always off.</p>
        <label className="modal-field"><textarea rows={6} value={holidays} onChange={(e) => setHolidays(e.target.value)} aria-label="Holiday dates" /></label>
        <div className="modal-actions"><button type="button" onClick={() => save({ holidays: holidays.split(/[\s,]+/).filter(Boolean) })}>Save holidays</button></div>
      </section>
    </>
  );
}
