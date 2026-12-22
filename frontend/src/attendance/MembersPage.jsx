import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api.js";
import PageHeader from "../components/PageHeader.jsx";
import { useToast } from "../components/Toast.jsx";
import { Link } from "react-router-dom";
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
  const [picking, setPicking] = useState(false);
  const [settings, setSettings] = useState(false);

  const load = useCallback(() => Promise.all([api.att("/members"), api.att("/timelines")]).then(([m, t]) => { setRows(m); setTimelines(t); }).catch((e) => toast(e.message, "bad")), [toast]);
  useEffect(() => { load(); }, [load]);

  const shown = useMemo(() => (rows || []).filter((r) => (showFormer || r.active) && (!q.trim() || (r.name + r.department).toLowerCase().includes(q.trim().toLowerCase()))), [rows, q, showFormer]);

  return (
    <>
      <PageHeader title="Team Members" subtitle={admin ? "Who is on the team, their hours and who approves their leave." : "The people on the team (only Admin can change them)."}
        meta={admin && <div className="at-actions"><button type="button" className="btn-ghost" onClick={() => setSettings(true)}>Departments & rules</button><button type="button" className="btn-ghost" onClick={() => setPicking(true)}>Select from users</button><button type="button" className="btn-ghost" onClick={() => setImporting(true)}>Paste from sheet</button><button type="button" onClick={() => setEdit({})}>Add person</button></div>} />
      <div className="at-bar">
        <input type="search" placeholder="Find a person or department" value={q} onChange={(e) => setQ(e.target.value)} />
        <label className="at-check"><input type="checkbox" checked={showFormer} onChange={(e) => setShowFormer(e.target.checked)} /> Show people who left</label>
        <span className="at-note" style={{ margin: 0 }}>{shown.length} shown</span>
      </div>
      {rows && shown.length === 0 && <Empty>{rows.length ? "No one matches." : "No team members yet. Add people, or paste them from the Attendance Sheet."}</Empty>}
      {shown.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Name</th><th>Department</th><th>Type</th><th>Mode</th><th>Timeline</th><th>Approver</th><th>Joined</th><th>Login</th><th />{admin && <th />}</tr></thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r._id}>
                  <td><b>{r.name}</b>{!r.active && <span className="badge badge-bad" style={{ marginLeft: 6 }}>Left {r.exitDate ? shortDate(r.exitDate) : ""}</span>}</td>
                  <td>{r.department || "—"}</td><td>{r.employmentType}</td><td>{r.workMode}</td>
                  <td>{r.timelineName || "—"}{r.allowance ? "" : <span className="at-note"> · no allowance</span>}</td>
                  <td>{r.teamLeaderName || <span className="badge badge-neutral">None</span>}</td>
                  <td>{r.joiningDate ? shortDate(r.joiningDate) : "—"}</td>
                  <td>{r.userEmail || <span className="at-note">Not linked</span>}</td>
                  <td>{r.active && <Link className="btn-ghost at-btn-link" to={`/attendance/leave?for=${r._id}`}>Leave</Link>}</td>
                  {admin && <td><button type="button" className="btn-ghost" onClick={() => setEdit(r)}>Edit</button></td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {edit && <MemberModal m={edit} timelines={timelines} departments={me.settings.departments} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); reloadMe(); }} />}
      {picking && <PickModal timelines={timelines} departments={me.settings.departments} onClose={() => setPicking(false)} onDone={() => { setPicking(false); load(); reloadMe(); }} />}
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
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const seq = useRef(0);

  // Preview by itself as soon as something is pasted or typed, so "Add people" turns on without a separate step.
  const preview = useCallback(async (t) => {
    const mine = ++seq.current;
    setChecking(true); setErr("");
    try {
      const r = await api.att("/members/import", { method: "POST", body: JSON.stringify({ text: t, dryRun: true }) });
      if (mine === seq.current) setPrev(r);
    } catch (e) { if (mine === seq.current) { setPrev(null); setErr(e.message); } } finally { if (mine === seq.current) setChecking(false); }
  }, []);
  useEffect(() => {
    if (!text.trim()) { seq.current += 1; setPrev(null); setChecking(false); setErr(""); return undefined; }
    setPrev(null);
    const t = setTimeout(() => preview(text), 450);
    return () => clearTimeout(t);
  }, [text, preview]);

  const add = async () => {
    setBusy(true); setErr("");
    try {
      const r = await api.att("/members/import", { method: "POST", body: JSON.stringify({ text, dryRun: false }) });
      toast(`${r.created} ${r.created === 1 ? "person" : "people"} added`, "good"); onDone();
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  const skipped = prev ? prev.rows.filter((r) => r.status === "exists").length : 0;
  const problems = prev ? prev.rows.filter((r) => r.status === "error").length : 0;
  return (
    <Modal title="Paste people from the sheet" sub="Copy rows from Google Sheets. Columns: Name, Department, Timings, Type (WFH / In Office), then optionally Employment type, Joining date (2026-11-16), Email, Phone. A single typed line also works, for example: Tanvi Negi - 12:30 - 09:30 WFH" onClose={onClose} wide>
      <textarea className="at-paste" value={text} onChange={(e) => setText(e.target.value)} placeholder={"Name\tDepartment\tTimings\tType\nRahul Bidlan\tCRE - Support\t9.30 – 6.30\tWFH"} />
      {err && <p className="modal-alert">{err}</p>}
      {checking && <p className="at-note">Checking the rows…</p>}
      {prev && !checking && (
        <>
          <p className="at-note">
            <b>{prev.willCreate}</b> will be added{prev.newTimelines.length ? `, and ${prev.newTimelines.length} new Timeline${prev.newTimelines.length === 1 ? "" : "s"} (${prev.newTimelines.join(", ")})` : ""}.
            {skipped > 0 && <> {skipped} already in the app (skipped).</>}{problems > 0 && <> {problems} with a problem.</>}
          </p>
          {prev.willCreate === 0 && <p className="at-warn">Nothing to add: {skipped > 0 ? "everyone pasted is already in the app (matched by name)" : "the rows have a problem"}. "Add people" stays off until at least one new person is in the list.</p>}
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
        <button type="button" className="btn-ghost" disabled={!text.trim() || checking} onClick={() => preview(text)}>Preview</button>
        <button type="button" disabled={busy || checking || !prev || !prev.willCreate} onClick={add}>{busy ? "Adding…" : `Add ${prev?.willCreate || ""} ${prev?.willCreate === 1 ? "person" : "people"}`.replace("  ", " ")}</button>
      </div>
    </Modal>
  );
}

// Tick people who already have a hub login and add them all as team members with one set of details.
function PickModal({ timelines, departments, onClose, onDone }) {
  const toast = useToast();
  const [opts, setOpts] = useState(null);
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState(() => new Set());
  const [f, setF] = useState({ department: "", employmentType: "Full-time", workMode: "WFH", timelineId: timelines[0]?._id || "", joiningDate: new Date().toISOString().slice(0, 10), teamLeaderId: "" });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  useEffect(() => { api.att("/members/logins").then(setOpts).catch((e) => setErr(e.message)); }, []);
  const shown = (opts?.logins || []).filter((u) => !q.trim() || (u.name + " " + u.email).toLowerCase().includes(q.trim().toLowerCase()));
  const toggle = (id) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const allShown = shown.length > 0 && shown.every((u) => picked.has(u._id));
  const set = (p) => setF((x) => ({ ...x, ...p }));
  const save = async (e) => {
    e.preventDefault(); setBusy(true); setErr("");
    try {
      const r = await api.att("/members/from-users", { method: "POST", body: JSON.stringify({ ...f, userIds: [...picked], teamLeaderId: f.teamLeaderId || undefined }) });
      toast(`${r.created} added${r.skipped ? `, ${r.skipped} already on the team` : ""}`, "good"); onDone();
    } catch (x) { setErr(x.message); setBusy(false); }
  };
  return (
    <Modal title="Select team members" sub="Tick the people from your hub logins who should be on the Attendance team." onClose={onClose} wide>
      <form onSubmit={save}>
        <div className="at-bar">
          <input type="search" placeholder="Find a person" value={q} onChange={(e) => setQ(e.target.value)} />
          <label className="at-check"><input type="checkbox" checked={allShown} onChange={() => setPicked((p) => { const n = new Set(p); shown.forEach((u) => (allShown ? n.delete(u._id) : n.add(u._id))); return n; })} /> Select all shown</label>
          <span className="at-note" style={{ margin: 0 }}>{picked.size} selected</span>
        </div>
        <div className="at-picklist">
          {!opts && !err && <p className="at-note">Loading…</p>}
          {opts && shown.length === 0 && <p className="at-note">{opts.logins.length ? "No one matches." : "Everyone with a login is already on the team."}</p>}
          {shown.map((u) => <label key={u._id} className="at-check"><input type="checkbox" checked={picked.has(u._id)} onChange={() => toggle(u._id)} /> <b>{u.name}</b> <small className="at-note">{u.email}</small></label>)}
        </div>
        <div className="at-row">
          <label className="modal-field">Department
            <input list="at-depts2" value={f.department} onChange={(e) => set({ department: e.target.value })} placeholder="Pick or type" />
            <datalist id="at-depts2">{departments.map((d) => <option key={d} value={d} />)}</datalist>
          </label>
          <label className="modal-field">Employment type<select value={f.employmentType} onChange={(e) => set({ employmentType: e.target.value })}>{TYPES.map((t) => <option key={t}>{t}</option>)}</select></label>
          <label className="modal-field">Works<select value={f.workMode} onChange={(e) => set({ workMode: e.target.value })}>{MODES.map((t) => <option key={t}>{t}</option>)}</select></label>
        </div>
        <div className="at-row">
          <label className="modal-field">Work Timeline<select required value={f.timelineId} onChange={(e) => set({ timelineId: e.target.value })}>{timelines.map((t) => <option key={t._id} value={t._id}>{t.name}</option>)}</select></label>
          <label className="modal-field">Joining date<input type="date" required value={f.joiningDate} onChange={(e) => set({ joiningDate: e.target.value })} /></label>
          <label className="modal-field">Leave approver
            <select value={f.teamLeaderId} onChange={(e) => set({ teamLeaderId: e.target.value })}>
              <option value="">The Coordinator (default)</option>
              {(opts?.approvers || []).map((a) => <option key={a._id} value={a._id}>{a.name}</option>)}
            </select>
          </label>
        </div>
        {err && <p className="modal-alert">{err}</p>}
        <div className="modal-actions"><button type="button" className="btn-ghost" onClick={onClose}>Cancel</button><button type="submit" disabled={busy || !picked.size}>{busy ? "Adding…" : `Add ${picked.size || ""} ${picked.size === 1 ? "person" : "people"}`.replace("  ", " ")}</button></div>
      </form>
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
