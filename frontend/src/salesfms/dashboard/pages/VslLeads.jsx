import React, { useEffect, useState } from "react";
import { api } from "../../api.js";
import PageHeader from "../../../components/PageHeader.jsx";
import "../sales-dashboard.css";

const STARTS = ["Tomorrow", "Next Week", "Next Month"];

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

  const load = (fresh) => {
    setLoading(true);
    setError("");
    return api.sd("/vsl-leads", fresh ? { fresh: 1 } : {})
      .then((d) => setLeads(d.leads))
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  };
  useEffect(() => { load(); }, []);

  if (!leads) {
    return error
      ? <div className="sd-notice sd-error">{error} <button type="button" className="ld-btn" onClick={() => load(true)}>Try again</button></div>
      : <p>Loading VSL leads…</p>;
  }

  const q = query.trim().toLowerCase();
  const shown = leads.filter((l) => (!start || l.start === start)
    && `${l.firstName} ${l.lastName} ${l.email} ${l.phone} ${l.adName}`.toLowerCase().includes(q));
  const chip = (value, label, count) => (
    <button key={label} type="button" className="ld-btn" aria-pressed={start === value}
      style={start === value ? { outline: "2px solid currentColor" } : undefined}
      onClick={() => setStart(value)}>{label}: <b>{count}</b></button>
  );

  return (
    <>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, margin: "0 0 12px", alignItems: "center" }}>
        {chip("", "All leads", leads.length)}
        {STARTS.map((s) => chip(s, `Start ${s.toLowerCase()}`, leads.filter((l) => l.start === s).length))}
        <input type="search" aria-label="Search leads" placeholder="Search name, phone, email or ad" value={query}
          onChange={(e) => setQuery(e.target.value)} style={{ marginLeft: "auto", minWidth: 260, padding: "8px 12px" }} />
        <button type="button" className="ld-btn" disabled={loading} onClick={() => load(true)}>{loading ? "Loading…" : "Refresh leads"}</button>
      </div>
      {error && <div className="sd-notice sd-error">{error}</div>}
      <div className="table-wrap" style={{ maxHeight: "70vh", overflow: "auto" }}>
        <table className="table">
          <thead><tr><th>Lead</th><th>Phone</th><th>Profile</th><th>Call slot</th><th>Invest</th><th>Start</th><th>Ad</th><th>Registered</th></tr></thead>
          <tbody>
            {shown.length === 0 && <tr><td colSpan={8}>No leads match.</td></tr>}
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
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
