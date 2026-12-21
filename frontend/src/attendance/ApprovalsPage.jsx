import React, { useCallback, useEffect, useState } from "react";
import { api } from "../api.js";
import PageHeader from "../components/PageHeader.jsx";
import { useToast } from "../components/Toast.jsx";
import { useAtt, Empty, StatusBadge } from "./ui.jsx";

export default function ApprovalsPage({ onChanged }) {
  const { me } = useAtt();
  const toast = useToast();
  const [tab, setTab] = useState("pending");
  const [rows, setRows] = useState(null);
  const [error, setError] = useState("");
  const [rejecting, setRejecting] = useState(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState("");

  const load = useCallback(() => api.att(`/approvals?status=${tab}`).then((r) => { setRows(r); setError(""); }).catch((e) => setError(e.message)), [tab]);
  useEffect(() => { setRows(null); load(); }, [load]);

  const decide = async (l, decision) => {
    setBusy(l._id);
    try {
      await api.att(`/leaves/${l._id}/decide`, { method: "POST", body: JSON.stringify({ decision, note: decision === "reject" ? note : "" }) });
      toast(decision === "approve" ? "Approved" : "Rejected", "good");
      setRejecting(null); setNote("");
      await load(); onChanged?.();
    } catch (e) { toast(e.message, "bad"); } finally { setBusy(""); }
  };
  const cancel = async (l) => {
    if (!window.confirm(`Cancel ${l.name}'s approved ${l.label}? Their days go back to unmarked.`)) return;
    try { await api.att(`/leaves/${l._id}/cancel`, { method: "POST" }); toast("Cancelled", "good"); load(); onChanged?.(); } catch (e) { toast(e.message, "bad"); }
  };

  return (
    <>
      <PageHeader title="Approvals" subtitle={me.roles.coordinator ? "At launch the Coordinator sees every request. Team Leaders see their own people's." : "Leave requests from the people you lead."} />
      <div className="at-bar">
        <div className="at-seg">{[["pending", "Waiting"], ["decided", "Decided"]].map(([k, l]) => <button key={k} type="button" className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{l}</button>)}</div>
      </div>
      {error && <div className="modal-alert">{error}</div>}
      {rows && rows.length === 0 && <Empty>{tab === "pending" ? "Nothing waiting for you." : "No decided requests yet."}</Empty>}
      {(rows || []).map((l) => (
        <div key={l._id} className="at-req">
          <div className="main">
            <b>{l.name}</b> <span className="at-note">{l.department}</span>
            <p style={{ color: "var(--ink)", fontWeight: 600 }}>{l.text}{l.days > 1 ? ` (${l.days} days)` : ""}</p>
            <p>{l.reason ? `"${l.reason}"` : "No reason given"}</p>
            {l.balanceNote && <p>{l.balanceNote}</p>}
            {tab === "decided" && <p>{l.status === "Cancelled" ? "Cancelled" : `${l.status} by ${l.decidedByName || "—"}`}{l.decisionNote ? ` · "${l.decisionNote}"` : ""}</p>}
            {rejecting === l._id && (
              <div className="at-reject">
                <input autoFocus placeholder="One line on why" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} onKeyDown={(e) => e.key === "Enter" && note.trim() && decide(l, "reject")} />
                <button type="button" className="btn-ghost danger" disabled={!note.trim() || busy === l._id} onClick={() => decide(l, "reject")}>Reject</button>
                <button type="button" className="btn-ghost" onClick={() => { setRejecting(null); setNote(""); }}>Back</button>
              </div>
            )}
          </div>
          <div className="side">
            {tab === "pending" ? (
              rejecting !== l._id && (
                <div className="at-actions">
                  <button type="button" disabled={busy === l._id} onClick={() => decide(l, "approve")}>Approve</button>
                  <button type="button" className="btn-ghost danger" onClick={() => { setRejecting(l._id); setNote(""); }}>Reject</button>
                </div>
              )
            ) : (
              <>
                <StatusBadge status={l.status} />
                {l.status === "Approved" && me.roles.canMark && <button type="button" className="btn-ghost danger" onClick={() => cancel(l)}>Cancel leave</button>}
              </>
            )}
          </div>
        </div>
      ))}
    </>
  );
}
