import React, { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../api.js";
import PageHeader from "../components/PageHeader.jsx";
import { useToast } from "../components/Toast.jsx";
import { useAtt, Modal, Empty, shortDate } from "./ui.jsx";

const TYPES = ["Full-time", "Part-time", "Intern", "Probation"];
const MODES = ["WFH", "In Office", "Hybrid"];

export default function MembersPage() {
  const { me, reloadMe } = useAtt();
  const toast = useToast();
  const admin = me.roles.admin;
  const [rows, setRows] = useState(null);
  const [timelines, setTimelines] = useState([]);
  const [q, setQ] = useState("");
  const [showFormer, setShowFormer] = useState(false);
  const [edit, setEdit] = useState(null);
  const [importing, setImporting] = useState(false);
  const [settings, setSettings] = useState(false);

  const load = useCallback(() => Promise.all([api.att("/members"), api.att("/timelines")]).then(([m, t]) => { setRows(m); setTimelines(t); }).catch((e) => toast(e.message, "bad")), [toast]);
  useEffect(() => { load(); }, [load]);

  const shown = useMemo(() => (rows || []).filter((r) => (showFormer || r.active) && (!q.trim() || (r.name + r.department).toLowerCase().includes(q.trim().toLowerCase()))), [rows, q, showFormer]);

  return (
    <>
      <PageHeader title="Team Members" subtitle={admin ? "Who is on the team, their hours and who approves their leave." : "The people on the team (only Admin can change them)."}
        meta={admin && <div className="at-actions"><button type="button" className="btn-ghost" onClick={() => setSettings(true)}>Departments & rules</button><button type="button" className="btn-ghost" onClick={() => setImporting(true)}>Paste from sheet</button><button type="button" onClick={() => setEdit({})}>Add person</button></div>} />
      <div className="at-bar">
        <input type="search" placeholder="Find a person or department" value={q} onChange={(e) => setQ(e.target.value)} />
        <label className="at-check"><input type="checkbox" checked={showFormer} onChange={(e) => setShowFormer(e.target.checked)} /> Show people who left</label>
        <span className="at-note" style={{ margin: 0 }}>{shown.length} shown</span>
      </div>
      {rows && shown.length === 0 && <Empty>{rows.length ? "No one matches." : "No team members yet. Add people, or paste them from the Attendance Sheet."}</Empty>}
      {shown.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Name</th><th>Department</th><th>Type</th><th>Mode</th><th>Timeline</th><th>Approver</th><th>Joined</th><th>Login</th>{admin && <th />}</tr></thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r._id}>
                  <td><b>{r.name}</b>{!r.active && <span className="badge badge-bad" style={{ marginLeft: 6 }}>Left {r.exitDate ? shortDate(r.exitDate) : ""}</span>}</td>
                  <td>{r.department || "—"}</td><td>{r.employmentType}</td><td>{r.workMode}</td>
                  <td>{r.timelineName || "—"}{r.allowance ? "" : <span className="at-note"> · no allowance</span>}</td>
                  <td>{r.teamLeaderName || <span className="badge badge-neutral">None</span>}</td>
                  <td>{r.joiningDate ? shortDate(r.joiningDate) : "—"}</td>
                  <td>{r.userEmail || <span className="at-note">Not linked</span>}</td>
                  {admin && <td><button type="button" className="btn-ghost" onClick={() => setEdit(r)}>Edit</button></td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {edit && <MemberModal m={edit} timelines={timelines} departments={me.settings.departments} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); reloadMe(); }} />}
      {importing && <ImportModal onClose={() => setImporting(false)} onDone={() => { setImporting(false); load(); reloadMe(); }} />}
      {settings && <SettingsModal onClose={() => setSettings(false)} onSaved={() => { setSettings(false); reloadMe(); }} />}
    </>
  );
}

function MemberModal({ m, timelines, departments, onClose, onSaved }) {
  const toast = useToast();
  const creating = !m._id;
  const today = new Date().toISOString().slice(0, 10);
  const [f, setF] = useState({
    name: m.name || "", phone: m.phone || "", department: m.department || "", employmentType: m.employmentType || "Full-time", workMode: m.workMode || "WFH",
    joiningDate: m.joiningDate || (creating ? today : ""), exitDate: m.exitDate || "", userId: m.userId || "", teamLeaderId: m.teamLeaderId || "", active: m.active !== false,
    timelineId: m.timelineId || timelines[0]?._id || "", effectiveFrom: "",
  });
  const [opts, setOpts] = useState({ logins: [], approvers: [] });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  useEffect(() => { api.att("/members/logins").then(setOpts).catch(() => {}); }, []);
  const set = (p) => setF((x) => ({ ...x, ...p }));
  const timelineChanged = !creating && f.timelineId !== m.timelineId;

  const save = async (e) => {
    e.preventDefault(); setBusy(true); setErr("");
    const body = { ...f, joiningDate: f.joiningDate || "", exitDate: f.exitDate || "" };
    if (!timelineChanged && !creating) { delete body.timelineId; delete body.effectiveFrom; }
    if (timelineChanged && !body.effectiveFrom) body.effectiveFrom = today;
    if (creating && !body.teamLeaderId) delete body.teamLeaderId; // the server picks the Coordinator
    if (creating) delete body.active;
    try { await api.att(creating ? "/members" : `/members/${m._id}`, { method: creating ? "POST" : "PUT", body: JSON.stringify(body) }); toast("Saved", "good"); onSaved(); } catch (x) { setErr(x.message); setBusy(false); }
  };
  // current login stays selectable
  const logins = [...(m.userId ? [{ _id: m.userId, name: m.name, email: m.userEmail }] : []), ...opts.logins];
  const approvers = [...opts.approvers];
  if (m.teamLeaderId && !approvers.some((a) => a._id === m.teamLeaderId)) approvers.push({ _id: m.teamLeaderId, name: m.teamLeaderName, email: "" });

  return (
    <Modal title={creating ? "Add a team member" : `Edit ${m.name}`} onClose={onClose} wide>
      <form onSubmit={save}>
        <div className="at-row">
          <label className="modal-field">Name<input required maxLength={120} value={f.name} onChange={(e) => set({ name: e.target.value })} /></label>
          <label className="modal-field">Phone<input maxLength={30} value={f.phone} onChange={(e) => set({ phone: e.target.value })} /></label>
        </div>
        <div className="at-row">
          <label className="modal-field">Department
            <input list="at-depts" value={f.department} onChange={(e) => set({ department: e.target.value })} placeholder="Pick or type a new one" />
            <datalist id="at-depts">{departments.map((d) => <option key={d} value={d} />)}</datalist>
          </label>
          <label className="modal-field">Employment type<select value={f.employmentType} onChange={(e) => set({ employmentType: e.target.value })}>{TYPES.map((t) => <option key={t}>{t}</option>)}</select></label>
          <label className="modal-field">Works<select value={f.workMode} onChange={(e) => set({ workMode: e.target.value })}>{MODES.map((t) => <option key={t}>{t}</option>)}</select></label>
        </div>
        <div className="at-row">
          <label className="modal-field">Work Timeline
            <select required value={f.timelineId} onChange={(e) => set({ timelineId: e.target.value })}>{timelines.map((t) => <option key={t._id} value={t._id}>{t.name}</option>)}</select>
          </label>
          {timelineChanged && <label className="modal-field">New hours start from<input type="date" value={f.effectiveFrom || today} onChange={(e) => set({ effectiveFrom: e.target.value })} /></label>}
        </div>
        <div className="at-row">
          <label className="modal-field">Joining date<input type="date" required={creating} value={f.joiningDate} onChange={(e) => set({ joiningDate: e.target.value })} /></label>
          <label className="modal-field">Exit date (if they have left)<input type="date" value={f.exitDate} onChange={(e) => set({ exitDate: e.target.value, active: e.target.value ? false : true })} /></label>
        </div>
        <div className="at-row">
          <label className="modal-field">Leave approver
            <select value={f.teamLeaderId} onChange={(e) => set({ teamLeaderId: e.target.value })}>
              <option value="">{creating ? "The Coordinator (default)" : "None (Admin steps in)"}</option>
              {approvers.map((a) => <option key={a._id} value={a._id}>{a.name}</option>)}
            </select>
          </label>
          <label className="modal-field">Linked login (so they can raise leave)
            <select value={f.userId} onChange={(e) => set({ userId: e.target.value })}>
              <option value="">Not linked</option>
              {logins.map((u) => <option key={u._id} value={u._id}>{u.name}{u.email ? ` · ${u.email}` : ""}</option>)}
            </select>
          </label>
        </div>
        {err && <p className="modal-alert">{err}</p>}
        <div className="modal-actions"><button type="button" className="btn-ghost" onClick={onClose}>Cancel</button><button type="submit" disabled={busy}>{busy ? "Saving…" : "Save"}</button></div>
      </form>
    </Modal>
  );
}

function ImportModal({ onClose, onDone }) {
  const toast = useToast();
  const [text, setText] = useState("");
  const [prev, setPrev] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const run = async (dryRun) => {
    setBusy(true); setErr("");
    try {
      const r = await api.att("/members/import", { method: "POST", body: JSON.stringify({ text, dryRun }) });
      if (dryRun) setPrev(r); else { toast(`${r.created} people added`, "good"); onDone(); }
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  return (
    <Modal title="Paste people from the sheet" sub="Copy rows from Google Sheets. Columns: Name, Department, Timings, Type (WFH / In Office), then optionally Employment type, Joining date (2026-11-16), Email, Phone." onClose={onClose} wide>
      <textarea className="at-paste" value={text} onChange={(e) => { setText(e.target.value); setPrev(null); }} placeholder={"Name\tDepartment\tTimings\tType\nRahul Bidlan\tCRE - Support\t9.30 – 6.30\tWFH"} />
      {err && <p className="modal-alert">{err}</p>}
      {prev && (
        <>
          <p className="at-note"><b>{prev.willCreate}</b> will be added{prev.newTimelines.length ? `, and ${prev.newTimelines.length} new Timeline${prev.newTimelines.length === 1 ? "" : "s"} (${prev.newTimelines.join(", ")})` : ""}.</p>
          <div className="table-wrap" style={{ maxHeight: 260 }}>
            <table className="table"><thead><tr><th>Name</th><th>Department</th><th>Timeline</th><th>Type</th><th /></tr></thead>
              <tbody>{prev.rows.map((r, i) => (
                <tr key={i}><td>{r.name || "—"}</td><td>{r.department}</td><td>{r.timeline}</td><td>{r.employmentType} · {r.workMode}</td>
                  <td>{r.status === "new" ? <span className="badge badge-good">New</span> : r.status === "exists" ? <span className="badge badge-neutral">Skipped</span> : <span className="badge badge-bad">Problem</span>}{r.note ? <small className="at-note"> {r.note}</small> : null}</td></tr>
              ))}</tbody></table>
          </div>
        </>
      )}
      <div className="modal-actions">
        <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
        <button type="button" className="btn-ghost" disabled={busy || !text.trim()} onClick={() => run(true)}>Preview</button>
        <button type="button" disabled={busy || !prev || !prev.willCreate} onClick={() => run(false)}>{busy ? "Adding…" : `Add ${prev?.willCreate || ""} people`}</button>
      </div>
    </Modal>
  );
}

function SettingsModal({ onClose, onSaved }) {
  const toast = useToast();
  const [s, setS] = useState(null);
  const [text, setText] = useState("");
  const [err, setErr] = useState("");
  useEffect(() => { api.att("/settings").then((x) => { setS(x); setText(x.departments.join("\n")); }).catch((e) => setErr(e.message)); }, []);
  const save = async (e) => {
    e.preventDefault();
    try {
      await api.att("/settings", { method: "PUT", body: JSON.stringify({ departments: text.split("\n"), shortLeaveMaxHours: Number(s.shortLeaveMaxHours), compForAll: s.compForAll }) });
      toast("Saved", "good"); onSaved();
    } catch (x) { setErr(x.message); }
  };
  return (
    <Modal title="Departments and rules" onClose={onClose}>
      {!s ? <p className="at-note">Loading…</p> : (
        <form onSubmit={save}>
          <label className="modal-field">Departments (one per line)<textarea rows={9} value={text} onChange={(e) => setText(e.target.value)} /></label>
          <label className="modal-field">Longest a Short Leave can be (hours)<input type="number" min="0.5" max="8" step="0.5" value={s.shortLeaveMaxHours} onChange={(e) => setS({ ...s, shortLeaveMaxHours: e.target.value })} /></label>
          <label className="at-check" style={{ marginBottom: 8 }}><input type="checkbox" checked={s.compForAll} onChange={(e) => setS({ ...s, compForAll: e.target.checked })} /> Interns, probation and part-time staff also earn a comp day when they work a weekly off</label>
          {err && <p className="modal-alert">{err}</p>}
          <div className="modal-actions"><button type="button" className="btn-ghost" onClick={onClose}>Cancel</button><button type="submit">Save</button></div>
        </form>
      )}
    </Modal>
  );
}
