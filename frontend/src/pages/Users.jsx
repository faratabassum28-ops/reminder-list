import React, { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { api } from "../api.js";
import { useAuth } from "../context/AuthContext.jsx";
import PageHeader from "../components/PageHeader.jsx";
import TableSkeleton from "../components/TableSkeleton.jsx";
import ToggleSwitch from "../components/ToggleSwitch.jsx";
import SearchInput from "../components/SearchInput.jsx";
import { useToast } from "../components/Toast.jsx";
import { avatarStyleFromString, initials } from "../utils/colorFromString.js";
import "./access/access.css";
import AppTab from "./access/AppTab.jsx";
import AddPeopleModal from "./access/AddPeopleModal.jsx";
import CopyAccessModal from "./access/CopyAccessModal.jsx";
import { APPS, APP_LABEL, ASSIGNABLE, ON_FOR_ALL, roleBody } from "./access/appAccess.js";

// A new account starts with the two apps everyone has; everything else is assigned in the app tabs.
const empty = { name: "", email: "", password: "", role: "member", slackId: "" };

export default function Users({ embedded = false }) {
  const { user: currentUser } = useAuth();
  const [params] = useSearchParams();
  const [users, setUsers] = useState(null);
  const [form, setForm] = useState(empty);
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState(null);
  const [resetId, setResetId] = useState(null);
  const [resetPassword, setResetPassword] = useState("");
  const [slackEditId, setSlackEditId] = useState(null);
  const [slackEditValue, setSlackEditValue] = useState("");
  const [slackSaving, setSlackSaving] = useState(false);
  const [q, setQ] = useState("");
  const [appTab, setAppTab] = useState(APPS.includes(params.get("app")) ? params.get("app") : "all");
  const [showInactive, setShowInactive] = useState(false);
  const [justAdded, setJustAdded] = useState(null); // { id, name, admin }
  const [addModal, setAddModal] = useState(null); // { app, pre }
  const [copyFor, setCopyFor] = useState(null); // the person who is getting someone else's access
  const [highlightId, setHighlightId] = useState(null);
  const [menuId, setMenuId] = useState(null); // which row's "⋯" menu is open
  const toast = useToast();

  const load = () => api.getUsers().then(setUsers).catch((e) => setError(e.message));
  useEffect(() => { load(); }, []);

  // jump to an app tab with one person lit up
  const jump = (app, id) => {
    setQ(""); setAppTab(app); setHighlightId(id || null);
    if (id) {
      const u = users?.find((x) => x._id === id);
      if (u?.active === false) setShowInactive(true);
    }
  };
  useEffect(() => {
    if (!highlightId) return;
    const t1 = setTimeout(() => document.querySelector(`[data-uid="${highlightId}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" }), 60);
    const t2 = setTimeout(() => setHighlightId(null), 3500);
    return () => { clearTimeout(t1); clearTimeout(t2); };
  }, [highlightId, appTab]);

  useEffect(() => {
    if (!menuId) return;
    const close = (e) => { if (!e.target.closest?.(".acc-menu-wrap")) setMenuId(null); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [menuId]);

  const replace = (updated) => setUsers((prev) => prev.map((x) => (x._id === updated._id ? updated : x)));

  // one save for one person: used by every dropdown / tick / × in the app tabs
  const save = async (u, body, msg) => {
    setBusyId(u._id);
    try {
      const updated = await api.updateUser(u._id, body);
      replace(updated);
      if (msg) toast(msg, "good");
      return updated;
    } catch (err) {
      toast(err.message, "bad");
      return null;
    } finally {
      setBusyId(null);
    }
  };

  const submit = async (e) => {
    e.preventDefault();
    try {
      const created = await api.createUser({ ...form, apps: ON_FOR_ALL });
      setForm(empty);
      await load();
      setJustAdded({ id: created._id, name: created.name || form.name, admin: created.role === "admin" });
      toast(`Added ${form.name} as ${form.role}`, "good");
    } catch (err) {
      setError(err.message);
      toast(err.message, "bad");
    }
  };

  const toggleActive = async (u) => {
    const updated = await save(u, { active: !u.active });
    if (updated) toast(`${u.name} marked ${updated.active ? "active" : "inactive"}`, "default");
  };
  const toggleRole = async (u) => {
    const nextRole = u.role === "admin" ? "member" : "admin";
    await save(u, { role: nextRole }, `${u.name} is now ${nextRole === "admin" ? "an Admin" : "a Member"}`);
  };

  const removeUser = async (u) => {
    try {
      await api.removeUser(u._id);
      setUsers((prev) => prev.filter((x) => x._id !== u._id));
      toast(`Removed ${u.name}`, "bad");
    } catch (err) { toast(err.message, "bad"); }
  };

  const submitReset = async (e, id) => {
    e.preventDefault();
    try {
      await api.updateUser(id, { password: resetPassword });
      setResetId(null); setResetPassword("");
      toast("Password reset", "good");
    } catch (err) { toast(err.message, "bad"); }
  };

  const saveSlackId = async (id) => {
    setSlackSaving(true);
    try {
      replace(await api.updateUser(id, { slackId: slackEditValue }));
      setSlackEditId(null);
      toast("Slack ID saved", "good");
    } catch (err) { toast(err.message, "bad"); }
    finally { setSlackSaving(false); }
  };

  // ---- app-tab actions -------------------------------------------------------------------------------------------
  const removeFrom = async (app, u) => {
    const next = u.apps.filter((a) => a !== app);
    if (!next.length) return toast("A user needs at least one app — deactivate them instead", "bad");
    await save(u, { apps: next }, `${u.name}: ${APP_LABEL[app]} access removed`);
  };

  const bulkRemove = async (app, list) => {
    let done = 0, skipped = 0;
    for (const u of list) {
      const next = u.apps.filter((a) => a !== app);
      if (!next.length) { skipped++; continue; }
      if (await save(u, { apps: next })) done++;
    }
    toast(`${done} ${done === 1 ? "person" : "people"} removed from ${APP_LABEL[app]}${skipped ? ` (${skipped} skipped — they would have no app left)` : ""}`, done ? "good" : "bad");
  };

  const addPeople = async (app, ids, cfg) => {
    let done = 0, failed = 0;
    for (const id of ids) {
      const u = users.find((x) => x._id === id);
      if (!u) continue;
      const apps = u.apps.includes(app) ? u.apps : [...u.apps, app];
      if (await save(u, { apps, ...roleBody(app, cfg, u) })) done++; else failed++;
    }
    if (done) toast(`${done} ${done === 1 ? "person" : "people"} added to ${APP_LABEL[app]}`, "good");
    if (failed) throw new Error(`${failed} could not be saved`);
  };

  const copyFromLead = async (list) => {
    let done = 0, skipped = 0;
    for (const u of list) {
      if (!u.apps.includes("leadfms")) { skipped++; continue; }
      if (await save(u, { salesFmsRole: u.leadFmsRole || "caller", salesFmsName: u.leadFmsName || "" })) done++;
    }
    toast(done ? `Role + caller name copied from Lead FMS for ${done} ${done === 1 ? "person" : "people"}${skipped ? ` (${skipped} have no Lead FMS access)` : ""}` : "Nobody ticked has Lead FMS access, so there was nothing to copy", done ? "good" : "bad");
  };

  const giveEveryone = async (app) => {
    let done = 0;
    for (const u of users.filter((x) => !x.apps.includes(app))) if (await save(u, { apps: [...u.apps, app] })) done++;
    if (done) toast(`${APP_LABEL[app]} turned on for ${done} more ${done === 1 ? "account" : "accounts"}`, "good");
  };

  // "Give Naina the same apps and roles as Harpreet" — caller names are not copied (they are one person's leads)
  const copyAccess = async (target, src) => {
    const apps = [...new Set([...src.apps, ...ON_FOR_ALL])];
    const body = {
      apps,
      canRequestWorkshops: !!src.canRequestWorkshops,
      ...(apps.includes("orders") ? { ordersRoles: src.ordersRoles || [] } : {}),
      ...(apps.includes("emi") ? { emiRole: src.emiRole || "CRM", emiCanVerify: !!src.emiCanVerify } : {}),
      ...(apps.includes("certificates") ? { certRole: src.certRole || "issuer" } : {}),
      ...(apps.includes("leadfms") ? { leadFmsRole: src.leadFmsRole || "caller" } : {}),
      ...(apps.includes("salesfms") ? { salesFmsRole: src.salesFmsRole || "caller" } : {}),
      ...(apps.includes("attendance") ? { attendanceRoles: src.attendanceRoles || [] } : {}),
    };
    const updated = await save(target, body, `${target.name} now has the same access as ${src.name}`);
    if (!updated) throw new Error("not saved");
  };

  const needle = q.trim().toLowerCase();
  const countOf = (id) => (users ? (id === "all" ? users.length : users.filter((u) => u.apps.includes(id)).length) : null);
  const allUsers = useMemo(() => {
    if (!users) return users;
    if (!needle) return users;
    return users.filter((u) => u.name.toLowerCase().includes(needle) || u.email.toLowerCase().includes(needle) || u.role.toLowerCase().includes(needle));
  }, [users, needle]);

  const addCandidates = addModal && users ? users.filter((u) => u.role !== "admin" && u.active !== false && !u.apps.includes(addModal.app)) : [];
  const copySources = copyFor && users ? users.filter((u) => u.role !== "admin" && u._id !== copyFor._id) : [];

  return (
    <div className={embedded ? "" : "page"}>
      {embedded ? (
        <div className="toolbar" style={{ marginBottom: 6 }}>{users && <span className="chip"><strong>{users.length}</strong> accounts</span>}</div>
      ) : (
        <PageHeader title="Users" subtitle="Who can sign in, and what they're allowed to do" meta={users && <span className="chip"><strong>{users.length}</strong> accounts</span>} />
      )}
      {error && <p className="error">{error}</p>}

      <form className="inline-form" onSubmit={submit}>
        <input placeholder="Name" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        <input placeholder="Email" required type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
        <input placeholder="Password (min 8 chars)" required type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
        <select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })} title="Admins can delete data, manage Settings and other accounts. Members do day-to-day work.">
          <option value="member">Member</option>
          <option value="admin">Admin</option>
        </select>
        <input placeholder="Slack ID (optional)" value={form.slackId} onChange={(e) => setForm({ ...form, slackId: e.target.value })} />
        <button type="submit">Add User</button>
      </form>
      <p className="form-hint">
        <strong>Admins</strong> can delete data, manage Settings and other accounts, and get every app automatically. <strong>Members</strong> do day-to-day work.
        Slack ID is optional; people can also set their own from the Account page. After adding someone, give them their apps in the app tabs below.
      </p>

      {justAdded && (
        <div className="acc-added" role="status">
          <div className="acc-added-top">
            <strong>✓ {justAdded.name} is added.</strong>
            <button type="button" className="modal-x" onClick={() => setJustAdded(null)} aria-label="Dismiss">×</button>
          </div>
          {justAdded.admin ? <span className="acc-muted">Admins get every app automatically — nothing more to assign.</span> : (
            <>
              <span className="acc-muted">Now add {justAdded.name} to apps:</span>
              <div className="acc-added-links">
                {ASSIGNABLE.map((a) => <button key={a} type="button" className="role-toggle role-admin" onClick={() => { setAddModal({ app: a, pre: [justAdded.id] }); setAppTab(a); }}>+ {APP_LABEL[a]}</button>)}
                <button type="button" className="link-btn" onClick={() => setCopyFor(users?.find((u) => u._id === justAdded.id) || null)}>or copy access from someone…</button>
              </div>
            </>
          )}
        </div>
      )}

      <div className="range-pills" role="tablist" aria-label="Assign people app by app" style={{ marginBottom: 10 }}>
        {[["all", "All users"], ...APPS.map((a) => [a, APP_LABEL[a]])].map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={appTab === id}
            className={"range-pill" + (appTab === id ? " range-pill-active" : "")} onClick={() => { setAppTab(id); setHighlightId(null); }}>
            {label}{users ? ` (${countOf(id)})` : ""}
          </button>
        ))}
      </div>

      <div className="toolbar acc-toolbar">
        <SearchInput value={q} onChange={setQ} placeholder={appTab === "all" ? "Search by name, email, or role… (press /)" : `Search ${APP_LABEL[appTab]} people… (press /)`} />
        {appTab !== "all" && (
          <label className="acc-inactive"><ToggleSwitch checked={showInactive} onChange={setShowInactive} label="Show inactive people" /> Show inactive</label>
        )}
      </div>

      {appTab !== "all" && users && (
        <AppTab key={appTab} app={appTab} users={users} needle={needle} showInactive={showInactive} busyId={busyId} highlightId={highlightId}
          save={save} removeFrom={removeFrom} bulkRemove={bulkRemove} copyFromLead={copyFromLead} giveEveryone={giveEveryone}
          openAdd={(app, pre) => setAddModal({ app, pre })} notify={toast} />
      )}
      {appTab !== "all" && !users && <TableSkeleton columns={5} rows={5} />}

      {appTab === "all" && (
        <div className="acc-panel">
          <p className="acc-hint">Accounts at a glance. Help Tickets and Help Slip are on for everyone, so they are not listed. Click an app name to open its tab with that person highlighted.</p>
          <table className="acc-table acc-all">
            <colgroup><col className="w-name" /><col className="w-email" /><col className="w-role" /><col className="w-status" /><col /><col className="w-act" /></colgroup>
            <thead>
              <tr><th>Name</th><th>Email</th><th>Account role</th><th>Status</th><th>Apps</th><th></th></tr>
            </thead>
            <tbody>
              {!users && <TableSkeleton columns={6} rows={5} />}
              {users && allUsers.length === 0 && <tr><td colSpan={6} className="empty-state">No users match "{q}".</td></tr>}
              {allUsers?.map((u) => (
                <tr key={u._id} className={u.active === false ? "row-inactive" : ""}>
                  <td>
                    <div className="name-cell">
                      <span className="avatar acc-av" style={avatarStyleFromString(u.name)}>{initials(u.name)}</span>
                      <span className="acc-nm" title={u.name}>{u.name}</span>{u._id === currentUser?.id && <span className="badge badge-neutral">You</span>}
                    </div>
                  </td>
                  <td className="acc-email" title={u.email}>{u.email}</td>
                  <td>
                    <button type="button" className={"role-toggle " + (u.role === "admin" ? "role-admin" : "role-member")} disabled={busyId === u._id} onClick={() => toggleRole(u)}
                      title={u.role === "admin" ? "Click to make this person a Member" : "Click to make this person an Admin"}>{u.role === "admin" ? "Admin" : "Member"}</button>
                  </td>
                  <td>
                    <label className="acc-status">
                      <ToggleSwitch checked={u.active !== false} disabled={busyId === u._id} label={`Toggle ${u.name} active status`} onChange={() => toggleActive(u)} />
                      <span className={u.active !== false ? "acc-on" : "acc-off"}>{u.active !== false ? "Active" : "Inactive"}</span>
                    </label>
                  </td>
                  <td>
                    <div className="acc-chip-row">
                      {u.role === "admin" ? <span className="acc-chip acc-chip-all">All apps</span> : (
                        ASSIGNABLE.filter((a) => u.apps.includes(a)).map((a) => (
                          <button key={a} type="button" className="acc-chip" title={`Open ${APP_LABEL[a]} with ${u.name} highlighted`} onClick={() => jump(a, u._id)}>{APP_LABEL[a]}</button>
                        ))
                      )}
                      {u.role !== "admin" && !ASSIGNABLE.some((a) => u.apps.includes(a)) && <span className="acc-muted">No apps yet</span>}
                    </div>
                  </td>
                  <td className="acc-act">
                    {resetId === u._id ? (
                      <form className="reset-pw-form acc-inlineform" onSubmit={(e) => submitReset(e, u._id)}>
                        <input type="password" placeholder="New password" required minLength={8} value={resetPassword} onChange={(e) => setResetPassword(e.target.value)} />
                        <button type="submit" className="link-btn">Save</button>
                        <button type="button" className="link-btn" onClick={() => { setResetId(null); setResetPassword(""); }}>Cancel</button>
                      </form>
                    ) : slackEditId === u._id ? (
                      <div className="acc-inlineform">
                        <input className="cell-edit-input" placeholder="Slack ID" value={slackEditValue} onChange={(e) => setSlackEditValue(e.target.value)} />
                        <button type="button" className="link-btn" disabled={slackSaving} onClick={() => saveSlackId(u._id)}>{slackSaving ? "Saving…" : "Save"}</button>
                        <button type="button" className="link-btn" disabled={slackSaving} onClick={() => setSlackEditId(null)}>Cancel</button>
                      </div>
                    ) : (
                      <div className="acc-act-row">
                        {u.role !== "admin" && <button type="button" className="acc-btn-sm" onClick={() => setCopyFor(u)}>Copy access…</button>}
                        <div className="acc-menu-wrap">
                          <button type="button" className="acc-more" aria-label={`More actions for ${u.name}`} aria-expanded={menuId === u._id} onClick={() => setMenuId(menuId === u._id ? null : u._id)}>⋯</button>
                          {menuId === u._id && (
                            <div className="acc-menu" role="menu">
                              <button type="button" role="menuitem" onClick={() => { setMenuId(null); setSlackEditId(u._id); setSlackEditValue(u.slackId || ""); }}>{u.slackId ? `Slack ID: ${u.slackId}` : "Add Slack ID"}</button>
                              <button type="button" role="menuitem" onClick={() => { setMenuId(null); setResetId(u._id); }}>Reset password</button>
                              {u._id !== currentUser?.id && <button type="button" role="menuitem" className="danger" onClick={() => { setMenuId(null); if (window.confirm(`Delete ${u.name}'s account? This cannot be undone.`)) removeUser(u); }}>Delete account</button>}
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {addModal && users && (
        <AddPeopleModal app={addModal.app} candidates={addCandidates} preselected={addModal.pre} onClose={() => setAddModal(null)} onSave={(ids, cfg) => addPeople(addModal.app, ids, cfg)} />
      )}
      {copyFor && users && (
        <CopyAccessModal target={copyFor} sources={copySources} onClose={() => setCopyFor(null)} onApply={(src) => copyAccess(copyFor, src)} />
      )}
    </div>
  );
}
