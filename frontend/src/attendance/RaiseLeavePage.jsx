import React, { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../api.js";
import PageHeader from "../components/PageHeader.jsx";
import { useToast } from "../components/Toast.jsx";
import { useSearchParams } from "react-router-dom";
import { useAtt, LEAVE_LABEL, StatusBadge, Empty, shortDate } from "./ui.jsx";

const TYPES = [
  ["EH", "Paid Leave", "One full day. 1 a month for full-time team members, no salary deduction."],
  ["SL", "Short Leave", "A slot of up to 2 hours (morning or evening). 2 a month for full-time team members, counted as present."],
  ["LC", "Casual Leave", "Planned leave: a full day, a half day, or a range of days."],
  ["LE", "Emergency Leave", "Unplanned leave: a full day, a half day, or a range of days."],
];

export default function RaiseLeavePage() {
  const { me, reloadCount } = useAtt();
  const toast = useToast();
  const today = me.today;
  const [people, setPeople] = useState([]);
  const [sp] = useSearchParams(); // /attendance/leave?for=<person> comes from the Leave button on Team Members and the Grid
  const [forId, setForId] = useState((me.roles.canMark && sp.get("for")) || me.profile?._id || "");
  const [type, setType] = useState("LC");
  const [start, setStart] = useState(today);
  const [end, setEnd] = useState("");
  const [half, setHalf] = useState("full");
  const [from, setFrom] = useState("10:00");
  const [to, setTo] = useState("11:00");
  const [reason, setReason] = useState("");
  const [bal, setBal] = useState(null);
  const [mine, setMine] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const onBehalf = me.roles.canMark && forId && forId !== me.profile?._id;
  const maxH = me.settings.shortLeaveMaxHours;

  useEffect(() => { if (me.roles.canMark) api.att("/members").then((l) => setPeople(l.filter((p) => p.active))).catch(() => {}); }, [me.roles.canMark]);
  const loadMine = useCallback(() => api.att("/leaves/mine").then(setMine).catch(() => setMine([])), []);
  useEffect(() => { loadMine(); }, [loadMine]);
  useEffect(() => {
    const ym = (start || today).slice(0, 7);
    api.att(`/leaves/balance?month=${ym}${onBehalf ? `&profileId=${forId}` : ""}`).then(setBal).catch(() => setBal(null));
  }, [start, forId, onBehalf, today, mine]);

  const single = type === "EH" || type === "SL";
  const isHalfable = (type === "LC" || type === "LE") && (!end || end === start);
  const blocked = useMemo(() => {
    if (!bal?.hasProfile) return {};
    const b = {};
    if (!bal.eligible) { b.EH = "Only for full-time team members"; b.SL = "Only for full-time team members"; }
    else {
      if (bal.EH.left < 1) b.EH = "Already used this month";
      if (bal.SL.left < 1) b.SL = "Both used this month";
    }
    return b;
  }, [bal]);
  useEffect(() => { if (blocked[type]) setType("LC"); }, [blocked, type]);

  const submit = async (e) => {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      const body = { type, startDate: start, endDate: single ? "" : end || start, part: isHalfable ? half : "full", reason, ...(type === "SL" ? { fromTime: from, toTime: to } : {}), ...(onBehalf ? { profileId: forId } : {}) };
      await api.att("/leaves", { method: "POST", body: JSON.stringify(body) });
      toast(onBehalf ? "Leave added and approved" : "Sent for approval", "good");
      setReason(""); setEnd(""); setHalf("full");
      await loadMine();
      reloadCount();
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  };

  const cancel = async (l) => {
    if (!window.confirm(`Cancel this ${LEAVE_LABEL[l.type]} (${l.text.split("·")[1]?.trim()})?`)) return;
    try { await api.att(`/leaves/${l._id}/cancel`, { method: "POST" }); toast("Cancelled", "good"); loadMine(); reloadCount(); } catch (err) { toast(err.message, "bad"); }
  };

  if (!me.profile && !me.roles.canMark) return <Empty>Your login isn't linked to a team-member profile yet. Ask Admin to link it (Team Members).</Empty>;

  return (
    <>
      <PageHeader title="Raise Leave" subtitle="Your Team Leader is told straight away and you hear back here." />
      {bal?.hasProfile && (
        <div className="cards">
          <div className={"card " + (bal.eligible ? "card-accent" : "")}><div className="card-label">Paid Leave left · {bal.month}</div><div className="card-value">{bal.eligible ? `${bal.EH.left} of ${bal.EH.total}` : "–"}</div></div>
          <div className={"card " + (bal.eligible ? "card-accent" : "")}><div className="card-label">Short Leaves left · {bal.month}</div><div className="card-value">{bal.eligible ? `${bal.SL.left} of ${bal.SL.total}` : "–"}</div></div>
        </div>
      )}
      {bal?.hasProfile && !bal.eligible && <p className="at-note">The monthly Paid Leave and Short Leaves are for full-time team members. Casual and Emergency Leave are open to everyone.</p>}

      <p className="at-note"><b>No salary deduction:</b> 1 Paid Leave and 2 Short Leaves a month (full-time team members), and any Comp-Off.</p>
      <form className="at-form" onSubmit={submit}>
        {me.roles.canMark && (
          <label className="modal-field">Leave for
            <select value={forId} onChange={(e) => setForId(e.target.value)}>
              {me.profile && <option value={me.profile._id}>Me ({me.profile.name})</option>}
              {people.filter((p) => p._id !== me.profile?._id).map((p) => <option key={p._id} value={p._id}>{p.name}{p.department ? ` · ${p.department}` : ""}</option>)}
            </select>
            {onBehalf && <span className="at-note" style={{ margin: 0 }}>Added on their behalf, so it is approved straight away.</span>}
          </label>
        )}
        <div className="modal-field" style={{ marginBottom: 0 }}>Type of leave</div>
        <div className="at-types">
          {TYPES.map(([k, name, hint]) => (
            <button key={k} type="button" className={"at-type" + (type === k ? " on" : "")} disabled={!!blocked[k]} onClick={() => setType(k)}>
              <b>{name}</b><small>{blocked[k] || (k === "SL" ? hint.replace("2 hours", `${maxH} hour${maxH === 1 ? "" : "s"}`) : hint)}</small>
            </button>
          ))}
        </div>
        <div className="at-row">
          <label className="modal-field">{single ? "Date" : "From"}
            <input type="date" required value={start} min={type === "LE" || type === "SL" ? today.slice(0, 8) + "01" : today} onChange={(e) => { setStart(e.target.value); if (end && end < e.target.value) setEnd(""); }} />
          </label>
          {!single && (
            <label className="modal-field">To (leave empty for one day)
              <input type="date" value={end} min={start} onChange={(e) => setEnd(e.target.value)} />
            </label>
          )}
          {type === "SL" && (<>
            <label className="modal-field">From time<input type="time" required value={from} onChange={(e) => setFrom(e.target.value)} /></label>
            <label className="modal-field">To time<input type="time" required value={to} onChange={(e) => setTo(e.target.value)} /></label>
          </>)}
        </div>
        {isHalfable && (
          <div className="modal-field">Day part
            <div className="at-seg">{[["full", "Full day"], ["first", "First half"], ["second", "Second half"]].map(([k, l]) => <button key={k} type="button" className={half === k ? "on" : ""} onClick={() => setHalf(k)}>{l}</button>)}</div>
          </div>
        )}
        <label className="modal-field">Reason{onBehalf ? " (optional)" : ""}
          <textarea rows={3} maxLength={500} required={!onBehalf} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="A line is enough" />
        </label>
        {error && <p className="modal-alert">{error}</p>}
        <div className="modal-actions" style={{ justifyContent: "flex-start" }}>
          <button type="submit" disabled={busy}>{busy ? "Sending…" : onBehalf ? "Add leave" : "Send for approval"}</button>
        </div>
      </form>

      <h3 style={{ margin: "26px 0 8px" }}>My requests</h3>
      {mine && mine.length === 0 && <Empty>No leave requests yet.</Empty>}
      {(mine || []).map((l) => (
        <div key={l._id} className="at-req">
          <div className="main">
            <b>{l.text}</b>
            <p>{l.reason || "No reason given"}</p>
            {l.status !== "Pending" && <p>{l.status === "Cancelled" ? "Cancelled" : `${l.status} by ${l.decidedByName || "—"}`}{l.decisionNote ? ` · "${l.decisionNote}"` : ""}</p>}
            {l.status === "Pending" && <p>Waiting for {l.approverName || "an approver"}</p>}
          </div>
          <div className="side">
            <StatusBadge status={l.status} />
            {(l.status === "Pending" || (l.status === "Approved" && l.startDate > today)) && <button type="button" className="btn-ghost" onClick={() => cancel(l)}>Cancel</button>}
          </div>
        </div>
      ))}
    </>
  );
}
