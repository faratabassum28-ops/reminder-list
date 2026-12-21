import React, { useMemo, useState } from "react";
import SearchInput from "../../components/SearchInput.jsx";
import { avatarStyleFromString, initials } from "../../utils/colorFromString.js";
import { APP_LABEL, ATT_HINT, ATT_LABEL, ATT_ROLES, CERT_LABEL, CERT_ROLES, EMI_ROLES, EMI_ROLE_HINT, TEAMS, TEAM_HINT, TEAM_LABEL, WS_LABEL, WS_ROLES, defaultRoleCfg } from "./appAccess.js";

// "+ Add people": tick everyone who should get this app, pick the role once, save once.
export default function AddPeopleModal({ app, candidates, preselected = [], onClose, onSave }) {
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState(() => new Set(preselected));
  const [cfg, setCfg] = useState(defaultRoleCfg);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const needle = q.trim().toLowerCase();
  const shown = useMemo(() => candidates.filter((u) => !needle || u.name.toLowerCase().includes(needle) || u.email.toLowerCase().includes(needle)), [candidates, needle]);
  const set = (patch) => setCfg((c) => ({ ...c, ...patch }));
  const tick = (id) => setPicked((p) => { const n = new Set(p); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const allShown = shown.length > 0 && shown.every((u) => picked.has(u._id));
  const toggleShown = () => setPicked((p) => { const n = new Set(p); shown.forEach((u) => (allShown ? n.delete(u._id) : n.add(u._id))); return n; });

  const save = async () => {
    if (!picked.size) return setErr("Tick at least one person");
    if (app === "orders" && !cfg.teams.length) return setErr("Order Analytics needs a role: tick Confirmation team, Dispatch team and/or Admin");
    setBusy(true); setErr("");
    try { await onSave([...picked], cfg); onClose(); } catch (e) { setErr(e.message); setBusy(false); }
  };
  const n = picked.size;

  return (
    <div className="modal-scrim" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="modal acc-modal" role="dialog" aria-label={`Add people to ${APP_LABEL[app]}`}>
        <div className="modal-head">
          <div><h3>Add people to {APP_LABEL[app]}</h3><p className="modal-sub">Tick the people, pick their role, save once.</p></div>
          <button type="button" className="modal-x" onClick={onClose} aria-label="Close">×</button>
        </div>
        <SearchInput value={q} onChange={setQ} placeholder="Search people without access…" />
        {candidates.length === 0 ? <p className="acc-empty">Everyone who is active already has {APP_LABEL[app]}.</p> : (
          <div className="acc-pick">
            <label className="acc-pick-row acc-pick-all"><input type="checkbox" checked={allShown} onChange={toggleShown} /> <span>{allShown ? "Untick all shown" : "Tick all shown"} ({shown.length})</span></label>
            {shown.map((u) => (
              <label key={u._id} className="acc-pick-row">
                <input type="checkbox" checked={picked.has(u._id)} onChange={() => tick(u._id)} />
                <span className="avatar acc-av" style={avatarStyleFromString(u.name)}>{initials(u.name)}</span>
                <span className="acc-pick-name">{u.name}<small>{u.email}</small></span>
              </label>
            ))}
            {shown.length === 0 && <p className="acc-empty">No one matches "{q}".</p>}
          </div>
        )}

        {app === "workshop" && (
          <label className="modal-field">Workshop role
            <select value={cfg.workshopRole} onChange={(e) => set({ workshopRole: e.target.value })}>{WS_ROLES.map((r) => <option key={r} value={r}>{WS_LABEL[r]}</option>)}</select>
          </label>
        )}
        {app === "orders" && (
          <div className="modal-field">Teams (tick any)
            <div className="acc-checks">{TEAMS.map((t) => (
              <label key={t} className="ws-inline-check" title={TEAM_HINT[t]}><input type="checkbox" checked={cfg.teams.includes(t)} onChange={(e) => set({ teams: e.target.checked ? [...cfg.teams, t] : cfg.teams.filter((x) => x !== t) })} /> {TEAM_LABEL[t]}</label>
            ))}</div>
          </div>
        )}
        {app === "certificates" && (
          <label className="modal-field">Role
            <select value={cfg.certRole} onChange={(e) => set({ certRole: e.target.value })}>{CERT_ROLES.map((r) => <option key={r} value={r}>{CERT_LABEL[r]}</option>)}</select>
          </label>
        )}
        {app === "emi" && (
          <div className="modal-field">Role
            <div className="acc-inline">
              <select value={cfg.emiRole} onChange={(e) => set({ emiRole: e.target.value })} title={EMI_ROLE_HINT[cfg.emiRole]}>{EMI_ROLES.map((r) => <option key={r} value={r}>{r}</option>)}</select>
              <label className="ws-inline-check"><input type="checkbox" checked={cfg.emiCanVerify} onChange={(e) => set({ emiCanVerify: e.target.checked })} /> Verifies payments</label>
            </div>
          </div>
        )}
        {(app === "leadfms" || app === "salesfms") && (
          <div className="modal-field">Role
            <select value={cfg.fmsRole} disabled={app === "salesfms" && cfg.copyFromLead} onChange={(e) => set({ fmsRole: e.target.value })}>
              <option value="caller">Caller</option><option value="admin">Admin</option>
            </select>
            {app === "salesfms" && (
              <label className="ws-inline-check" style={{ marginTop: 6 }}><input type="checkbox" checked={cfg.copyFromLead} onChange={(e) => set({ copyFromLead: e.target.checked })} /> Copy role + caller name from Lead FMS (for people who have it)</label>
            )}
          </div>
        )}
        {app === "attendance" && (
          <div className="modal-field">Role (tick none for a plain team member)
            <div className="acc-checks">{ATT_ROLES.map((r) => (
              <label key={r} className="ws-inline-check" title={ATT_HINT[r]}><input type="checkbox" checked={cfg.attRoles.includes(r)} onChange={(e) => set({ attRoles: e.target.checked ? [...cfg.attRoles, r] : cfg.attRoles.filter((x) => x !== r) })} /> {ATT_LABEL[r]}</label>
            ))}</div>
          </div>
        )}
        {err && <p className="modal-alert">{err}</p>}
        <div className="modal-actions">
          <button type="button" className="btn-ghost" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="button" onClick={save} disabled={busy || !n}>{busy ? "Saving…" : n ? `Add ${n} ${n === 1 ? "person" : "people"}` : "Add people"}</button>
        </div>
      </div>
    </div>
  );
}
