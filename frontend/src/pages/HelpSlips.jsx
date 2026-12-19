import React, { useEffect, useState } from "react";
import { api } from "../api.js";
import { useToast } from "../components/Toast.jsx";
import PageHeader from "../components/PageHeader.jsx";
import SearchInput from "../components/SearchInput.jsx";
import TableSkeleton from "../components/TableSkeleton.jsx";
import RaiseSlipModal from "../components/RaiseSlipModal.jsx";
import { StatusBadge, fmtDateTime, isOverdue, STATUS_FILTERS } from "../components/TicketStatus.jsx";
import { useDebouncedValue } from "../hooks/useDebouncedValue.js";
import { usePolling } from "../hooks/usePolling.js";
import { useDateFilter } from "../hooks/useDateFilter.js";
import TicketDateFilter, { addTicketDateParams, dateKey } from "../components/TicketDateFilter.jsx";

// The member-facing page of the Help Slip app. Two tabs:
//   Inbox            -> Help Slips other doers raised TO me (only I can see these)
//   Submitted by me  -> Help Slips I raised to others
// Admins see everything on the separate "All Help Slips" page.
// (Same flow as pages/HelpTickets.jsx, on /api/help-slips.)
export default function HelpSlips({ onChanged }) {
  const toast = useToast();
  const [meta, setMeta] = useState(null);
  const [box, setBox] = useState("inbox");
  const [status, setStatus] = useState("");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState({ rows: null, total: 0, pages: 1, summary: {} });
  const [error, setError] = useState("");
  const [raising, setRaising] = useState(false);
  const [openId, setOpenId] = useState(null);
  const debouncedQ = useDebouncedValue(q, 250);
  const dateFilter = useDateFilter(() => setPage(1));
  const [dateBy, setDateBy] = useState("createdAt");
  const dKey = dateKey(dateFilter, dateBy);
  const limit = 20;

  useEffect(() => { api.getHelpSlipMeta().then(setMeta).catch((e) => setError(e.message)); }, []);

  const load = () => {
    if (dateFilter.error) return;
    const p = new URLSearchParams({ box, page, limit });
    if (status) p.set("status", status);
    if (debouncedQ.trim()) p.set("q", debouncedQ.trim());
    addTicketDateParams(p, dateFilter, dateBy);
    api.getHelpSlips(`?${p}`).then((d) => { setData(d); setError(""); }).catch((e) => setError(e.message));
  };
  useEffect(load, [box, status, page, debouncedQ, dKey]);
  usePolling(load, 20000);
  useEffect(() => { setPage(1); }, [box, status, debouncedQ, dKey]);

  const switchBox = (b) => { setBox(b); setData((d) => ({ ...d, rows: null })); setOpenId(null); };
  const refresh = () => { load(); onChanged?.(); };

  const canRaise = Boolean(meta);

  return (
    <div className="page">
      <PageHeader
        title="Help Slip"
        subtitle="Raise a query to a teammate — it appears only to them and in the #help-slip channel"
        meta={canRaise && <button type="button" className="btn-slip" onClick={() => setRaising(true)}>＋ New Help Slip</button>}
      />
      {error && <p className="error">{error}</p>}
      {meta && !meta.me && (
        <p className="form-hint">
          Your login isn't linked to a Doer record yet, so you can't receive Help Slips. You can still raise them.
        </p>
      )}

      <div className="range-pills" role="tablist">
        {[["inbox", "Inbox"], ["sent", "Submitted by me"]].map(([k, label]) => (
          <button key={k} type="button" role="tab" aria-selected={box === k}
            className={box === k ? "range-pill range-pill-active" : "range-pill"} onClick={() => switchBox(k)}>
            {label}
          </button>
        ))}
      </div>

      <div className="toolbar">
        <SearchInput value={q} onChange={setQ} placeholder="Search query, person, department or #number… (press /)" />
        <div className="row-actions">
          <button type="button" className={"link-btn generate-btn" + (!status ? " filter-pill-active" : "")} onClick={() => setStatus("")}>
            All
          </button>
          {STATUS_FILTERS.map((s) => (
            <button key={s} type="button" className={"link-btn generate-btn" + (status === s ? " filter-pill-active" : "")}
              onClick={() => setStatus(status === s ? "" : s)}>
              {s} <strong>{data.summary?.[s] ?? 0}</strong>
            </button>
          ))}
        </div>
      </div>

      <TicketDateFilter filter={dateFilter} dateBy={dateBy} setDateBy={setDateBy} />

      <div className="ticket-list">
        {!data.rows && <TableSkeleton columns={1} rows={5} />}
        {data.rows && data.rows.length === 0 && (
          <div className="empty-state">
            {q.trim() || status || dateFilter.active
              ? "No Help Slips match those filters."
              : box === "inbox"
                ? "Nothing here — no one has raised a Help Slip to you."
                : "You haven't submitted any Help Slips yet."}
          </div>
        )}
        {data.rows?.map((s) => (
          <SlipCard key={s._id} s={s} box={box} open={openId === s._id}
            onToggle={() => setOpenId(openId === s._id ? null : s._id)}
            onChanged={refresh} toast={toast} />
        ))}
      </div>

      {data.rows && data.rows.length > 0 && data.pages > 1 && (
        <div className="pagination">
          <button disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</button>
          <span>Page {data.page} of {data.pages} ({data.total.toLocaleString()} total)</span>
          <button disabled={page >= data.pages} onClick={() => setPage((p) => p + 1)}>Next</button>
        </div>
      )}

      {raising && meta && (
        <RaiseSlipModal
          meta={meta}
          onClose={() => setRaising(false)}
          onCreated={() => { setRaising(false); switchBox("sent"); refresh(); }}
        />
      )}
    </div>
  );
}

function SlipCard({ s, box, open, onToggle, onChanged, toast }) {
  const [note, setNote] = useState(s.resolutionNote || "");
  const [busy, setBusy] = useState(false);
  const inbox = box === "inbox";

  const setStatus = async (status) => {
    setBusy(true);
    try {
      await api.updateHelpSlip(s._id, { status, resolutionNote: note });
      toast(`Help Slip #${s.slipNo} marked ${status}`, "good");
      onChanged();
    } catch (err) {
      toast(err.message, "bad");
    } finally {
      setBusy(false);
    }
  };

  const withdraw = async () => {
    if (!window.confirm(`Withdraw Help Slip #${s.slipNo}? This deletes it.`)) return;
    setBusy(true);
    try {
      await api.deleteHelpSlip(s._id);
      toast("Help Slip withdrawn", "good");
      onChanged();
    } catch (err) {
      toast(err.message, "bad");
      setBusy(false);
    }
  };

  const sols = [["1st", s.solution1], ["2nd", s.solution2], ["3rd", s.solution3]];

  return (
    <div className={"ticket-card" + (open ? " open" : "") + (inbox && s.status === "Open" ? " ticket-new" : "")}>
      <button type="button" className="ticket-head" onClick={onToggle} aria-expanded={open}>
        <span className="ticket-no">#{s.slipNo}</span>
        <span className="ticket-main">
          <span className="ticket-issue">{s.query}</span>
          <span className="ticket-meta">
            {inbox ? <>From <strong>{s.submittedBy?.name}</strong>{s.department ? ` (${s.department})` : ""}</> : <>To <strong>{s.raisedTo?.name}</strong></>}
            {" · "}{fmtDateTime(s.createdAt)}
            {s.plannedResolution && (
              <> · <span className={isOverdue(s) ? "ticket-overdue" : ""}>Due {fmtDateTime(s.plannedResolution)}</span></>
            )}
          </span>
        </span>
        <StatusBadge status={s.status} />
      </button>

      {open && (
        <div className="ticket-body">
          <p className="ticket-full">{s.query}</p>
          <div className="hs-solutions">
            {sols.map(([label, v]) => (
              <div key={label}><b>{label} best solution</b>{v ? v : <span className="hs-empty">—</span>}</div>
            ))}
          </div>
          <dl className="ticket-facts">
            <div><dt>Submitted by</dt><dd>{s.submittedBy?.name || "—"}</dd></div>
            <div><dt>Department</dt><dd>{s.department || "—"}</dd></div>
            <div><dt>Raised to</dt><dd>{s.raisedTo?.name || "—"}</dd></div>
            <div><dt>PC accountable</dt><dd>{s.pcAccountable?.name || "—"}</dd></div>
            <div><dt>Planned resolution</dt><dd className={isOverdue(s) ? "ticket-overdue" : ""}>{fmtDateTime(s.plannedResolution)}</dd></div>
            {s.resolvedAt && <div><dt>Resolved</dt><dd>{fmtDateTime(s.resolvedAt)}</dd></div>}
          </dl>

          {inbox || (s.canUpdate && !s.raisedTo?._id) ? (
            <>
              <label className="modal-field">Resolution note (optional)
                <textarea rows={2} value={note} maxLength={2000} onChange={(e) => setNote(e.target.value)}
                  placeholder="What was done / what's the update?" />
              </label>
              <div className="ticket-actions">
                {s.status !== "In Progress" && s.status !== "Resolved" && (
                  <button type="button" className="btn-ghost" disabled={busy} onClick={() => setStatus("In Progress")}>Start working</button>
                )}
                {s.status !== "Resolved"
                  ? <button type="button" disabled={busy} onClick={() => setStatus("Resolved")}>Mark resolved</button>
                  : <button type="button" className="btn-ghost" disabled={busy} onClick={() => setStatus("Open")}>Reopen</button>}
              </div>
            </>
          ) : (
            <>
              {s.resolutionNote && <p className="ticket-note"><strong>Note from {s.raisedTo?.name}:</strong> {s.resolutionNote}</p>}
              {s.canResolve && (
                <label className="modal-field">Resolution note (optional)
                  <textarea rows={2} value={note} maxLength={2000} onChange={(e) => setNote(e.target.value)} placeholder="How was it resolved?" />
                </label>
              )}
              <div className="ticket-actions">
                {s.canResolve && <button type="button" disabled={busy} onClick={() => setStatus("Resolved")}>Mark resolved</button>}
                {s.status === "Open" && <button type="button" className="btn-ghost danger" disabled={busy} onClick={withdraw}>Withdraw Help Slip</button>}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
