import React, { useEffect, useState } from "react";
import { api } from "../api.js";
import PageHeader from "../components/PageHeader.jsx";
import { useAtt, CODES, LEGEND, MonthNav, DOW, Empty, StatusBadge, cellText, cellTitle, shortDate } from "./ui.jsx";

export default function CalendarPage() {
  const { me } = useAtt();
  const [month, setMonth] = useState(me.month);
  const [d, setD] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => { setD(null); api.att(`/calendar?month=${month}`).then(setD).catch((e) => setError(e.message)); }, [month]);

  if (error) return <div className="modal-alert">{error}</div>;
  if (!d) return <p className="at-note">Loading…</p>;
  if (!d.hasProfile) return <Empty>Your login isn't linked to a team-member profile yet. Ask Admin to link it (Team Members).</Empty>;

  const first = new Date(`${month}-01T00:00:00Z`).getUTCDay(); // 0 = Sunday
  const lead = (first + 6) % 7; // Monday first
  const holidayBy = new Map(d.holidays.map((h) => [h.date, h]));
  return (
    <>
      <PageHeader title="My Calendar" subtitle={`${d.profile.name}${d.profile.department ? ` · ${d.profile.department}` : ""}${d.profile.timeline ? ` · ${d.profile.timeline}` : ""}`} meta={d.locked && <span className="at-lock">🔒 Month closed</span>} />
      <div className="at-bar"><MonthNav month={month} onChange={setMonth} /></div>
      <div className="cards">
        <div className="card card-good"><div className="card-label">Present</div><div className="card-value">{d.totals.F}</div></div>
        <div className="card card-neutral"><div className="card-label">Half days</div><div className="card-value">{d.totals.H}</div></div>
        <div className="card card-bad"><div className="card-label">Leave days</div><div className="card-value">{d.totals.L}</div></div>
        {d.balance.eligible && <div className="card card-accent"><div className="card-label">Extra Holiday left</div><div className="card-value">{d.balance.EH.left} of {d.balance.EH.total}</div></div>}
        {d.balance.eligible && <div className="card card-accent"><div className="card-label">Short Leaves left</div><div className="card-value">{d.balance.SL.left} of {d.balance.SL.total}</div></div>}
      </div>
      <div className="at-cal">
        {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((x) => <div key={x} className="dow">{x}</div>)}
        {Array.from({ length: lead }, (_, i) => <div key={"o" + i} className="at-day out" />)}
        {d.cells.map((c) => {
          const cls = CODES[c.c]?.cls || "blank";
          const hol = holidayBy.get(c.date);
          return (
            <div key={c.date} className={`at-day ${cls}` + (c.date === d.today ? " today" : "")} title={cellTitle(c)}>
              <span className="d">{Number(c.date.slice(8))}</span>
              {c.c !== "" && c.c !== "NA" && <span className={"at-chip " + cls}>{cellText(c)}</span>}
              {(hol || c.n) && <small>{c.n || hol?.name}</small>}
              {c.c === "" && c.date < d.today && <small>not marked</small>}
            </div>
          );
        })}
      </div>
      <div className="at-legend">{LEGEND.map((c) => <span key={c}><i className={"at-chip " + CODES[c].cls}>{c}</i>{CODES[c].label}</span>)}</div>

      <h3 style={{ margin: "22px 0 8px" }}>Leave requests in {month}</h3>
      {d.leaves.length === 0 && <Empty>No leave requests this month.</Empty>}
      {d.leaves.map((l) => (
        <div key={l._id} className="at-req">
          <div className="main"><b>{l.text}</b><p>{l.reason || "—"}</p>{l.decisionNote && <p>"{l.decisionNote}"</p>}</div>
          <div className="side"><StatusBadge status={l.status} /></div>
        </div>
      ))}
    </>
  );
}
