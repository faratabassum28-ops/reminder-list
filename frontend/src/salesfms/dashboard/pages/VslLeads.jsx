import React, { useEffect, useRef, useState } from "react";
import { api } from "../../api.js";
import PageHeader from "../../../components/PageHeader.jsx";
import "../sales-dashboard.css";

const STARTS = ["Tomorrow", "Next Week", "Next Month"];
const STATUSES = ["DNP", "Call Later", "Already enrolled", "Not interested", "Out of service", "Invalid", "Wrong number"];
const TABS = [["all", "All leads"], ["today", "Today Follow-ups"], ["delayed", "Delayed Follow-ups"]];

// "today" = due today, "delayed" = due before today
export function dueGroup(lead) {
  if (!lead.due) return "";
  const start = new Date(); start.setHours(0, 0, 0, 0);
  const due = new Date(lead.due);
  if (due < start) return "delayed";
  return due < new Date(+start + 864e5) ? "today" : "";
}
const when = (d) => new Date(d).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

export default function VslLeads() {
  return (
    <div className="page sd">
      <PageHeader title="VSL Leads" subtitle="Lead call funnel from the Tarot Mastery MasterSheet." />
      <VslList />
    </div>
  );
}

function VslList() {
  const [leads, setLeads] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState("");
  const [start, setStart] = useState("");
  const [callers, setCallers] = useState(null); // admin only
  const [tab, setTab] = useState("today");
  const [call, setCall] = useState(null); // the call being logged
  const [saving, setSaving] = useState(false);
  const dialog = useRef(null);
  useEffect(() => { if (call && !dialog.current?.open) dialog.current?.showModal(); }, [call]);

  const save = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      await api.sdSaveVsl({ key: call.key, status: call.status, note: call.note, nextAt: call.nextAt ? new Date(call.nextAt).toISOString() : "" });
      setCall(null);
      await load();
      window.dispatchEvent(new Event("vsl-changed")); // refresh the sidebar dot
    } catch (err) { setCall((c) => ({ ...c, error: err.message })); }
    setSaving(false);
  };

  const load = (fresh) => {
    setLoading(true);
    setError("");
    return api.sd("/vsl-leads", fresh ? { fresh: 1 } : {})
      .then((d) => { setLeads(d.leads); setCallers(d.callers || null); })
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  };
  useEffect(() => { load(); }, []);

  if (!leads) {
    return error
      ? <div className="sd-notice sd-error">{error} <button type="button" className="ld-btn" onClick={() => load(true)}>Try again</button></div>
      : <p>Loading VSL leads…</p>;
  }

  const assign = (key, assignedTo) => api.sdVslAssignee({ key, assignedTo })
    .then(() => load()).then(() => window.dispatchEvent(new Event("vsl-changed")))
    .catch((e) => setError(e.message));

  const q = query.trim().toLowerCase();
  const inTab = (l, t) => t === "all" || dueGroup(l) === t;
  const shown = leads.filter((l) => inTab(l, tab) && (!start || l.start === start)
    && `${l.firstName} ${l.lastName} ${l.email} ${l.phone} ${l.adName}`.toLowerCase().includes(q));
  if (tab !== "all") shown.sort((a, b) => new Date(a.due) - new Date(b.due));
  const chip = (value, label, count) => (
    <button key={label} type="button" className="ld-btn" aria-pressed={start === value}
      style={start === value ? { outline: "2px solid currentColor" } : undefined}
      onClick={() => setStart(value)}>{label}: <b>{count}</b></button>
  );

  return (
    <>
      <div className="sd-tabs" role="tablist">
        {TABS.map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={tab === id} className={"sd-tab" + (tab === id ? " sd-tab-on" : "")} onClick={() => setTab(id)}>
            {label} ({leads.filter((l) => inTab(l, id)).length})
          </button>
        ))}
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, margin: "0 0 12px", alignItems: "center" }}>
        {chip("", "Any start", leads.filter((l) => inTab(l, tab)).length)}
        {STARTS.map((s) => chip(s, `Start ${s.toLowerCase()}`, leads.filter((l) => inTab(l, tab) && l.start === s).length))}
        <input type="search" aria-label="Search leads" placeholder="Search name, phone, email or ad" value={query}
          onChange={(e) => setQuery(e.target.value)} style={{ marginLeft: "auto", minWidth: 260, padding: "8px 12px" }} />
        <button type="button" className="ld-btn" disabled={loading} onClick={() => load(true)}>{loading ? "Loading…" : "Refresh leads"}</button>
      </div>
      {error && <div className="sd-notice sd-error">{error}</div>}
      <div className="table-wrap" style={{ maxHeight: "70vh", overflow: "auto" }}>
        <table className="table">
          <thead><tr><th>Lead</th><th>Phone</th><th>Profile</th><th>Call slot</th><th>Invest</th><th>Start</th><th>Ad</th><th>Registered</th><th>Follow-up</th>{callers && <th>Assigned to</th>}</tr></thead>
          <tbody>
            {shown.length === 0 && <tr><td colSpan={10}>No leads here.</td></tr>}
            {shown.map((l, i) => (
              <tr key={`${l.email}-${i}`}>
                <td><b>{`${l.firstName} ${l.lastName}`.trim() || "—"}</b><br /><small>{l.email}</small></td>
                <td>{l.phone ? <a href={`tel:${l.phone}`}>{l.phone}</a> : "—"}</td>
                <td>{l.profession || "—"}<br /><small>{l.state}</small></td>
                <td>{l.callSlot || "—"}</td>
                <td>{l.invest || "—"}</td>
                <td>{l.start || "—"}</td>
                <td title={l.campaign}>{l.adName || "—"}<br /><small>{l.source}</small></td>
                <td>{l.registered}</td>
                <td>
                  <small>{l.due ? `Due ${when(l.due)}` : "Closed"}{l.attempts > 0 && ` · ${l.status} (${l.attempts})`}</small>
                  {l.note && <><br /><small>{l.note}</small></>}<br />
                  <button type="button" className="ld-btn" onClick={() => setCall({ key: l.key, name: l.firstName || l.email, status: "", note: "", nextAt: "" })}>Log call</button>
                </td>
                {callers && (
                  <td>
                    <select aria-label="Assigned to" value={l.assignedTo} onChange={(e) => assign(l.key, e.target.value)}>
                      <option value="">Unassigned</option>
                      {[...new Set([...callers, l.assignedTo].filter(Boolean))].map((n) => <option key={n}>{n}</option>)}
                    </select>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {call && (
        <dialog ref={dialog} onClose={() => setCall(null)} style={{ margin: "auto", width: "min(380px, 92vw)", padding: 20, borderRadius: 12, border: "1px solid var(--line)", background: "var(--panel)", color: "var(--ink)" }}>
          <form onSubmit={save} style={{ display: "grid", gap: 10 }}>
            <h3 style={{ margin: 0 }}>Call with {call.name}</h3>
            <label>Status
              <select required value={call.status} onChange={(e) => setCall({ ...call, status: e.target.value })} style={{ width: "100%" }}>
                <option value="">Choose…</option>
                {STATUSES.map((s) => <option key={s}>{s}</option>)}
              </select>
            </label>
            {["DNP", "Call Later"].includes(call.status) && (
              <label>Next call {call.status === "DNP" && "(blank = tomorrow)"}
                <input type="datetime-local" required={call.status === "Call Later"} value={call.nextAt} onChange={(e) => setCall({ ...call, nextAt: e.target.value })} style={{ width: "100%" }} />
              </label>
            )}
            <label>Note<textarea rows={3} value={call.note} onChange={(e) => setCall({ ...call, note: e.target.value })} style={{ width: "100%" }} /></label>
            {call.error && <div className="sd-notice sd-error">{call.error}</div>}
            <div style={{ display: "flex", gap: 8 }}>
              <button type="submit" className="ld-btn ld-btn-solid" disabled={saving}>{saving ? "Saving…" : "Save call"}</button>
              <button type="button" className="ld-btn" onClick={() => dialog.current.close()}>Cancel</button>
            </div>
          </form>
        </dialog>
      )}
    </>
  );
}
