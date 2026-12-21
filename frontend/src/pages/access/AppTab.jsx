import React, { useState } from "react";
import ConfirmDeleteButton from "../../components/ConfirmDeleteButton.jsx";
import { avatarStyleFromString, initials } from "../../utils/colorFromString.js";
import { APP_HINT, APP_LABEL, ATT_HINT, ATT_LABEL, ATT_ROLES, CERT_LABEL, CERT_ROLES, EMI_ROLES, EMI_ROLE_HINT, FMS_FIELDS, ON_FOR_ALL, TEAMS, TEAM_HINT, TEAM_LABEL, WS_LABEL, WS_ROLES, groupsFor } from "./appAccess.js";

const ROLE_HEAD = { workshop: "Workshop role", orders: "Teams (tick any)", certificates: "Certificate role", emi: "EMI role", leadfms: "Role · caller name", salesfms: "Role · caller name", attendance: "Role (none = team member)" };

// One app's tab: only this app's columns, people grouped by role, "No access" at the bottom.
export default function AppTab({ app, users, needle, showInactive, busyId, highlightId, save, removeFrom, bulkRemove, openAdd, copyFromLead, giveEveryone, notify }) {
  const [sel, setSel] = useState(() => new Set());
  const label = APP_LABEL[app];

  if (ON_FOR_ALL.includes(app)) {
    const have = users.filter((u) => u.apps.includes(app)).length;
    return (
      <div className="acc-panel">
        <p className="acc-hint">{APP_HINT[app]}</p>
        <div className="acc-onall">
          <span className="badge badge-good">On for all {have}</span>
          <span className="acc-muted">Nothing to assign — every account has {label}.</span>
          {have < users.length && (
            <button type="button" className="link-btn" onClick={() => giveEveryone(app)}>{users.length - have} account{users.length - have > 1 ? "s don't" : " doesn't"} have it — turn on for everyone</button>
          )}
        </div>
      </div>
    );
  }

  const matches = (u) => !needle || u.name.toLowerCase().includes(needle) || u.email.toLowerCase().includes(needle);
  const visible = users.filter((u) => (showInactive || u.active !== false) && matches(u));
  const admins = visible.filter((u) => u.role === "admin");
  const members = visible.filter((u) => u.role !== "admin");
  const withAccess = members.filter((u) => u.apps.includes(app));
  const noAccess = members.filter((u) => !u.apps.includes(app));
  const groups = groupsFor(app, withAccess);
  const hasRole = app !== "reminder";
  const cols = 4 + (hasRole ? 1 : 0) + 1; // tick, name, email, access, [role], remove
  const selIds = [...sel].filter((id) => withAccess.some((u) => u._id === id));
  const tick = (id) => setSel((p) => { const n = new Set(p); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const fms = FMS_FIELDS[app];

  const roleCell = (u) => {
    const busy = busyId === u._id;
    switch (app) {
      case "workshop":
        return (
          <select value={u.canRequestWorkshops ? "coordinator" : "owner"} disabled={busy} title="Coordinators can also add new workshops"
            onChange={(e) => save(u, { canRequestWorkshops: e.target.value === "coordinator" }, `${u.name}: ${WS_LABEL[e.target.value]}`)}>
            {WS_ROLES.map((r) => <option key={r} value={r}>{WS_LABEL[r]}</option>)}
          </select>
        );
      case "orders":
        return (
          <div className="acc-chips">{TEAMS.map((t) => {
            const on = (u.ordersRoles || []).includes(t);
            return (
              <button key={t} type="button" className={"role-toggle " + (on ? "role-admin" : "role-member")} disabled={busy} title={`${TEAM_HINT[t]}. Click to ${on ? "remove" : "add"}.`}
                onClick={() => {
                  const next = on ? u.ordersRoles.filter((x) => x !== t) : [...(u.ordersRoles || []), t];
                  if (!next.length) return notify("Order Analytics needs at least one team — use × to remove the person instead", "bad");
                  save(u, { ordersRoles: next }, `${u.name}: ${TEAM_LABEL[t]} ${on ? "removed" : "added"}`);
                }}>{on ? "✓ " : "+ "}{TEAM_LABEL[t]}</button>
            );
          })}</div>
        );
      case "certificates":
        return (
          <select value={u.certRole || "issuer"} disabled={busy} onChange={(e) => save(u, { certRole: e.target.value }, `${u.name}: role updated`)}>
            {CERT_ROLES.map((r) => <option key={r} value={r}>{CERT_LABEL[r]}</option>)}
          </select>
        );
      case "emi":
        return (
          <div className="acc-inline">
            <select value={u.emiRole || "CRM"} disabled={busy} title={EMI_ROLE_HINT[u.emiRole || "CRM"]} onChange={(e) => save(u, { emiRole: e.target.value }, `${u.name}: role updated`)}>
              {EMI_ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
            </select>
            <label className="ws-inline-check" title="Accounts: may mark payments as verified"><input type="checkbox" checked={!!u.emiCanVerify} disabled={busy} onChange={(e) => save(u, { emiCanVerify: e.target.checked }, `${u.name}: role updated`)} /> Verifies</label>
          </div>
        );
      case "leadfms":
      case "salesfms":
        return (
          <div className="acc-inline">
            <select value={u[fms.role] || "caller"} disabled={busy} onChange={(e) => save(u, { [fms.role]: e.target.value }, `${u.name}: role updated`)}>
              <option value="caller">Caller</option><option value="admin">Admin</option>
            </select>
            <input className="acc-name-in" key={u._id + ":" + (u[fms.name] || "")} defaultValue={u[fms.name] || ""} placeholder="Caller name" title="Leads are assigned to this name (blank = their account name)" disabled={busy}
              onBlur={(e) => { const v = e.target.value.trim(); if (v !== (u[fms.name] || "")) save(u, { [fms.name]: v }, `${u.name}: caller name saved`); }} />
          </div>
        );
      case "attendance":
        return (
          <div className="acc-chips">{ATT_ROLES.map((r) => {
            const on = (u.attendanceRoles || []).includes(r);
            return (
              <button key={r} type="button" className={"role-toggle " + (on ? "role-admin" : "role-member")} disabled={busy} title={`${ATT_HINT[r]}. Click to ${on ? "remove" : "add"}.`}
                onClick={() => save(u, { attendanceRoles: on ? u.attendanceRoles.filter((x) => x !== r) : [...(u.attendanceRoles || []), r] }, `${u.name}: ${ATT_LABEL[r]} ${on ? "removed" : "added"}`)}>{on ? "✓ " : "+ "}{ATT_LABEL[r]}</button>
            );
          })}</div>
        );
      default: return null;
    }
  };

  const nameCell = (u) => (
    <div className="name-cell"><span className="avatar acc-av" style={avatarStyleFromString(u.name)}>{initials(u.name)}</span><span className="acc-nm">{u.name}</span>{u.active === false && <span className="badge badge-bad">Inactive</span>}</div>
  );

  return (
    <div className="acc-panel">
      <p className="acc-hint">{APP_HINT[app]}</p>
      <div className="acc-bar">
        <button type="button" onClick={() => openAdd(app, [])}>+ Add people</button>
        {app === "salesfms" && (
          <button type="button" className="btn-ghost" disabled={!selIds.length} onClick={() => copyFromLead(selIds.map((id) => withAccess.find((u) => u._id === id)))}
            title={selIds.length ? "Fill in role + caller name from each ticked person's Lead FMS settings" : "Tick people below first"}>Copy from Lead FMS{selIds.length ? ` (${selIds.length})` : ""}</button>
        )}
        {selIds.length > 0 && (
          <button type="button" className="btn-ghost danger" onClick={() => { if (window.confirm(`Remove ${selIds.length} ${selIds.length === 1 ? "person" : "people"} from ${label}?`)) { bulkRemove(app, selIds.map((id) => withAccess.find((u) => u._id === id))); setSel(new Set()); } }}>Remove from this app ({selIds.length})</button>
        )}
      </div>

      {admins.length > 0 && (
        <div className="acc-admins"><strong>Admins (all apps)</strong><span>{admins.map((u) => u.name).join(", ")}</span></div>
      )}

      <table className="acc-table">
        <thead>
          <tr>
            <th className="acc-c-tick"><input type="checkbox" aria-label="Tick everyone shown" checked={withAccess.length > 0 && selIds.length === withAccess.length} onChange={(e) => setSel(e.target.checked ? new Set(withAccess.map((u) => u._id)) : new Set())} /></th>
            <th>Name</th><th>Email</th><th className="acc-c-acc">Has access</th>
            {hasRole && <th className="acc-c-role">{ROLE_HEAD[app]}</th>}
            <th className="acc-c-x"></th>
          </tr>
        </thead>
        <tbody>
          {groups.map((g) => (
            <React.Fragment key={g.key}>
              {(groups.length > 1 || g.key !== "all") && <tr className="acc-grp"><td colSpan={cols}>{g.label} <span className="acc-count">{g.rows.length}</span></td></tr>}
              {g.rows.length === 0 && <tr><td colSpan={cols} className="acc-none">No one yet</td></tr>}
              {g.rows.map((u) => (
                <tr key={u._id} data-uid={u._id} className={(u.active === false ? "row-inactive " : "") + (highlightId === u._id ? "acc-hl" : "")}>
                  <td className="acc-c-tick"><input type="checkbox" aria-label={`Tick ${u.name}`} checked={sel.has(u._id)} onChange={() => tick(u._id)} /></td>
                  <td>{nameCell(u)}</td>
                  <td className="acc-email" title={u.email}>{u.email}</td>
                  <td className="acc-c-acc"><span className="badge badge-good">On</span></td>
                  {hasRole && <td className="acc-c-role">{roleCell(u)}</td>}
                  <td className="acc-c-x"><ConfirmDeleteButton label="×" confirmLabel="Remove?" onConfirm={() => removeFrom(app, u)} /></td>
                </tr>
              ))}
            </React.Fragment>
          ))}
          {withAccess.length === 0 && groups.length === 0 && <tr><td colSpan={cols} className="acc-none">No one has {label} yet — use “+ Add people”.</td></tr>}
          {noAccess.length > 0 && (
            <>
              <tr className="acc-grp acc-grp-no"><td colSpan={cols}>No access <span className="acc-count">{noAccess.length}</span></td></tr>
              {noAccess.map((u) => (
                <tr key={u._id} data-uid={u._id} className={(u.active === false ? "row-inactive " : "") + (highlightId === u._id ? "acc-hl" : "")}>
                  <td className="acc-c-tick"></td>
                  <td>{nameCell(u)}</td>
                  <td className="acc-email" title={u.email}>{u.email}</td>
                  <td className="acc-c-acc"><span className="badge badge-neutral">Off</span></td>
                  {hasRole && <td className="acc-c-role"></td>}
                  <td className="acc-c-x"><button type="button" className="link-btn" onClick={() => openAdd(app, [u._id])}>+ Add</button></td>
                </tr>
              ))}
            </>
          )}
        </tbody>
      </table>
    </div>
  );
}
