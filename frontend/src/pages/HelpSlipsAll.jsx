import React, { useEffect, useState } from "react";
import { api } from "../api.js";
import { useToast } from "../components/Toast.jsx";
import PageHeader from "../components/PageHeader.jsx";
import SearchInput from "../components/SearchInput.jsx";
import TableSkeleton from "../components/TableSkeleton.jsx";
import { StatusBadge, fmtDateTime, isOverdue, STATUS_FILTERS } from "../components/TicketStatus.jsx";
import { useDebouncedValue } from "../hooks/useDebouncedValue.js";
import { usePolling } from "../hooks/usePolling.js";
import { useDateFilter } from "../hooks/useDateFilter.js";
import TicketDateFilter, { addTicketDateParams, dateKey } from "../components/TicketDateFilter.jsx";

// Inline "update note" box — the person it was raised to writes why/what changed (e.g. "waiting
// for vendor", "fixed, please re-check") and it is saved on the slip. Read-only for everyone else.
function NoteCell({ slip, busy, onSave, readOnly }) {
  const saved = slip.resolutionNote || "";
  const [text, setText] = useState(saved);
  useEffect(() => { setText(saved); }, [saved, slip._id]);
  const dirty = text.trim() !== saved.trim();
  if (readOnly) return <div className="ticket-note-cell muted">{saved || "—"}</div>;
  return (
    <div className="ticket-note-cell">
      <textarea rows={2} maxLength={2000} value={text} disabled={busy}
        placeholder="Add a note to explain this update…"
        onChange={(e) => setText(e.target.value)}
        aria-label={`Update note for Help Slip ${slip.slipNo}`} />
      {dirty && (
        <div className="ticket-note-actions">
          <button type="button" className="btn-pill" disabled={busy} onClick={() => onSave(slip, text)}>Save note</button>
          <button type="button" className="link-btn" disabled={busy} onClick={() => setText(saved)}>Cancel</button>
        </div>
      )}
    </div>
  );
}

// Admin-only overview of EVERY Help Slip raised by anyone to anyone
// (GET /api/help-slips?box=all is rejected for non-admins on the server).
export default function HelpSlipsAll({ onChanged }) {
  const toast = useToast();
  const [status, setStatus] = useState("");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState({ rows: null, total: 0, pages: 1, summary: {} });
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState(null);
  const debouncedQ = useDebouncedValue(q, 250);
  const dateFilter = useDateFilter(() => setPage(1));
  const [dateBy, setDateBy] = useState("createdAt");
  const dKey = dateKey(dateFilter, dateBy);
  const limit = 25;

  const load = () => {
    if (dateFilter.error) return;
    const p = new URLSearchParams({ box: "all", page, limit });
    if (status) p.set("status", status);
    if (debouncedQ.trim()) p.set("q", debouncedQ.trim());
    addTicketDateParams(p, dateFilter, dateBy);
    api.getHelpSlips(`?${p}`).then((d) => { setData(d); setError(""); }).catch((e) => setError(e.message));
  };
  useEffect(load, [status, page, debouncedQ, dKey]);
  usePolling(load, 20000);
  useEffect(() => { setPage(1); }, [status, debouncedQ, dKey]);

  const total = STATUS_FILTERS.reduce((n, s) => n + (data.summary?.[s] || 0), 0);

  const changeStatus = async (s, next) => {
    setBusyId(s._id);
    try {
      await api.updateHelpSlip(s._id, { status: next });
      load();
      onChanged?.();
    } catch (err) {
      toast(err.message, "bad");
    } finally {
      setBusyId(null);
    }
  };

  const saveNote = async (s, resolutionNote) => {
    setBusyId(s._id);
    try {
      await api.updateHelpSlip(s._id, { resolutionNote });
      toast("Note saved", "good");
      load();
    } catch (err) {
      toast(err.message, "bad");
    } finally {
      setBusyId(null);
    }
  };

  const remove = async (s) => {
    if (!window.confirm(`Delete Help Slip #${s.slipNo} permanently?`)) return;
    setBusyId(s._id);
    try {
      await api.deleteHelpSlip(s._id);
      toast("Help Slip deleted", "good");
      load();
      onChanged?.();
    } catch (err) {
      toast(err.message, "bad");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="page">
      <PageHeader
        title="All Help Slips"
        subtitle="Every Help Slip, newest first — anyone can mark a slip resolved; only the person it was raised to can change it otherwise"
        meta={data.rows && <span className="chip"><strong>{total.toLocaleString()}</strong> {debouncedQ || status || dateFilter.active ? "in view" : "total"}</span>}
      />
      {error && <p className="error">{error}</p>}

      <div className="cards">
        {[["Open", "Open", "card-bad"], ["In Progress", "In progress", "card-accent"]].map(([key, label, tone]) => (
          <button key={key} type="button" className={`card ${tone} card-filter` + (status === key ? " card-filter-active" : "")}
            aria-pressed={status === key} title={status === key ? `Showing ${label.toLowerCase()} Help Slips — click to clear` : `Show only ${label.toLowerCase()} Help Slips`}
            onClick={() => setStatus(status === key ? "" : key)}>
            <div className="card-label">{label}</div>
            <div className="card-value">{data.rows ? data.summary[key] ?? 0 : "…"}</div>
          </button>
        ))}
        <div className="card card-good"><div className="card-label">Resolved</div><div className="card-value">{data.rows ? data.summary.Resolved ?? 0 : "…"}</div></div>
      </div>

      <div className="toolbar">
        <SearchInput value={q} onChange={setQ} placeholder="Search query, submitted by, raised to, department or #… (press /)" />
        <div className="row-actions">
          <button type="button" className={"link-btn generate-btn" + (!status ? " filter-pill-active" : "")} onClick={() => setStatus("")}>All</button>
          {STATUS_FILTERS.map((s) => (
            <button key={s} type="button" className={"link-btn generate-btn" + (status === s ? " filter-pill-active" : "")}
              onClick={() => setStatus(status === s ? "" : s)}>{s}</button>
          ))}
        </div>
      </div>

      <TicketDateFilter filter={dateFilter} dateBy={dateBy} setDateBy={setDateBy} />

      <div className="table-panel">
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>#</th>
                <th>Raised</th>
                <th>Submitted By</th>
                <th>Department</th>
                <th>Raised To</th>
                <th>PC</th>
                <th className="col-task">Query</th>
                <th>Best Solutions</th>
                <th>Planned Resolution</th>
                <th>Status</th>
                <th className="col-note">Note (for update)</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {!data.rows && <TableSkeleton columns={12} rows={8} />}
              {data.rows && data.rows.length === 0 && (
                <tr><td colSpan={12} className="empty-state">{q.trim() || status || dateFilter.active ? "No Help Slips match those filters." : "No Help Slips have been raised yet."}</td></tr>
              )}
              {data.rows?.map((s) => (
                <tr key={s._id}>
                  <td>{s.slipNo}</td>
                  <td>{fmtDateTime(s.createdAt)}</td>
                  <td>{s.submittedBy?.name || <span className="muted">—</span>}</td>
                  <td>{s.department || <span className="muted">—</span>}</td>
                  <td>{s.raisedTo?.name || <span className="muted">—</span>}</td>
                  <td>{s.pcAccountable?.name || <span className="muted">—</span>}</td>
                  <td className="col-task ticket-cell-issue" title={s.query}>{s.query}</td>
                  <td className="ticket-cell-issue" title={[s.solution1, s.solution2, s.solution3].filter(Boolean).join("\n")}>
                    {[s.solution1, s.solution2, s.solution3].filter(Boolean).join(" · ") || <span className="muted">—</span>}
                  </td>
                  <td className={isOverdue(s) ? "ticket-overdue" : ""}>{fmtDateTime(s.plannedResolution)}</td>
                  <td>
                    {s.canUpdate ? (
                      <select className="ticket-status-select" value={s.status} disabled={busyId === s._id}
                        onChange={(e) => changeStatus(s, e.target.value)} aria-label={`Status of Help Slip ${s.slipNo}`}>
                        {STATUS_FILTERS.map((x) => <option key={x}>{x}</option>)}
                      </select>
                    ) : (
                      <span title={`Only ${s.raisedTo?.name || "the person it was raised to"} can change this, except marking it resolved`}>
                        <StatusBadge status={s.status} />
                      </span>
                    )}
                    {!s.canUpdate && s.canResolve && <button type="button" className="link-btn" disabled={busyId === s._id} onClick={() => changeStatus(s, "Resolved")}>✓ Mark resolved</button>}
                  </td>
                  <td className="col-note">
                    <NoteCell slip={s} busy={busyId === s._id} onSave={saveNote} readOnly={!s.canUpdate} />
                  </td>
                  <td>
                    <button type="button" className="link-btn danger" disabled={busyId === s._id} onClick={() => remove(s)} title="Delete Help Slip">🗑</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {data.rows && data.pages > 1 && (
        <div className="pagination">
          <button disabled={page <= 1} onClick={() => setPage(1)}>« First</button>
          <button disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</button>
          <span>Page {data.page} of {data.pages} ({data.total.toLocaleString()} Help Slips)</span>
          <button disabled={page >= data.pages} onClick={() => setPage((p) => p + 1)}>Next</button>
          <button disabled={page >= data.pages} onClick={() => setPage(data.pages)}>Last »</button>
        </div>
      )}
    </div>
  );
}
