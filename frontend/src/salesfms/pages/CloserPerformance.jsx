import React, { useCallback, useEffect, useState } from "react";
import PageHeader from "../../components/PageHeader.jsx";
import PageLoader from "../../components/PageLoader.jsx";
import { api } from "../api.js";
import { avatarStyleFromString, initials } from "../../utils/colorFromString.js";
import { useLeads } from "../LeadsContext.jsx";
import { Stats, Panel } from "../ui.jsx";
import { downloadCsv } from "../leadUtils.js";

// Closer performance — everybody on the team can see it. Weekly view: weeks run TUESDAY to MONDAY. Monthly view: calendar months (1st to last day).
// assigned = leads handed to the closer · connected = somebody picked up · converted / money = enrollments tagged to the closer in the revenue sheet.

const inr = (n) => "₹" + Number(n || 0).toLocaleString("en-IN", { maximumFractionDigits: 0 });
const lakh = (n) => (n >= 1e5 ? "₹" + (n / 1e5).toFixed(2) + " L" : inr(n));
const pc = (v) => (v == null ? "—" : v + "%");
const num = (n) => Number(n || 0).toLocaleString("en-IN");
const dayLabel = (ymd) => new Date(ymd + "T00:00:00Z").toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const shortLabel = (ymd) => new Date(ymd + "T00:00:00Z").toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
const weekLabel = (from, to) => `${dayLabel(from)} → ${dayLabel(to)}`;
const monthLabel = (ymd) => new Date(ymd + "T00:00:00Z").toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });
const monthShort = (ymd) => new Date(ymd + "T00:00:00Z").toLocaleDateString("en-IN", { month: "short", year: "2-digit", timeZone: "UTC" });

// what the Day-by-day and Last-weeks tables can show
const METRICS = [
  ["received", "Revenue Gen", (v) => lakh(v)],
  ["converted", "Converted", num],
  ["assigned", "Leads assigned", num],
  ["reached", "Connected", num],
];

// ---- one closer, line by line: every enrollment behind the Revenue / Converted numbers + every lead handed to them ----
function CloserDetail({ target, week, mode, label, admin, onClose }) {
  const { toast } = useLeads();
  const [d, setD] = useState(null), [tab, setTab] = useState("enroll");
  useEffect(() => { let live = true; api.ldCloserDetail(target, week, mode).then((x) => live && setD(x)).catch((e) => { toast(e.message, "bad"); onClose(); }); return () => { live = false; }; }, [target, week, mode]);
  useEffect(() => { const k = (e) => e.key === "Escape" && onClose(); window.addEventListener("keydown", k); return () => window.removeEventListener("keydown", k); }, [onClose]);
  const exportCsv = () => downloadCsv(`closer-${(d.name || "closer").replace(/\W+/g, "-").toLowerCase()}-${d.from}.csv`, [
    ["ENROLLMENTS", d.name, d.from + " to " + d.to], ["Enrolled on", "S No", "Student", ...(admin ? ["Phone", "Email"] : []), "Programme", "Closed By (as in sheet)", "Payment status", "Programme fee", "Amount received", "Amount due"],
    ...d.enrollments.map((e) => [e.date, e.sNo, e.student, ...(admin ? [e.phone, e.email] : []), e.program, e.closedBy, e.pymtStatus, e.programFee, e.received, e.due]),
    ["TOTAL", "", "", ...(admin ? ["", ""] : []), "", "", "", d.enrollments.reduce((s, e) => s + e.programFee, 0), d.enrollments.reduce((s, e) => s + e.received, 0), d.enrollments.reduce((s, e) => s + e.due, 0)],
    [], ["LEADS ASSIGNED"], ["Assigned on", "Lead", ...(admin ? ["Phone"] : []), "Connected", "Calls", "Last status", "Workshop"],
    ...d.leads.map((l) => [l.date, l.name, ...(admin ? [l.phone] : []), l.connected ? "Yes" : "No", l.calls, l.lastStatus, l.workshop]),
  ]);
  return (
    <div className="modal-scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal cp-detail" role="dialog" aria-modal="true" aria-label="Closer details">
        <div className="modal-head">
          <div><h3>{d ? d.name : "Loading…"}</h3><p className="modal-sub">{label} · everything behind this person's numbers</p></div>
          <button type="button" className="modal-x" onClick={onClose} aria-label="Close">×</button>
        </div>
        {!d ? <PageLoader /> : (
          <>
            <div className="cp-sum">
              <div><b>{lakh(d.summary.received)}</b><span>Revenue Gen</span></div>
              <div><b>{num(d.summary.converted)}</b><span>Converted</span></div>
              <div><b>{lakh(d.summary.fee)}</b><span>Programme fee</span></div>
              <div><b>{lakh(d.summary.due)}</b><span>Amount due</span></div>
              {!d.other && <div><b>{num(d.summary.assigned)}</b><span>Leads assigned</span></div>}
              {!d.other && <div><b>{num(d.summary.reached)}</b><span>Connected</span></div>}
            </div>
            <div className="pf-bar" style={{ margin: "10px 0" }}>
              <button type="button" className={"pf-pill" + (tab === "enroll" ? " on" : "")} onClick={() => setTab("enroll")}>Enrollments ({d.enrollments.length})</button>
              {!d.other && <button type="button" className={"pf-pill" + (tab === "leads" ? " on" : "")} onClick={() => setTab("leads")}>Leads assigned ({d.leads.length})</button>}
              <button type="button" className="ld-btn" style={{ marginLeft: "auto" }} onClick={exportCsv}>⬇ Download to cross-check</button>
            </div>
            {tab === "enroll" && (
              <div className="table-wrap ld-flush cp-detail-table"><table className="table pf-table cp-table">
                <thead><tr><th>Enrolled</th><th>S No</th><th>Student</th><th>Programme</th><th>Closed By in sheet</th><th>Status</th><th className="n">Fee</th><th className="n">Received</th><th className="n">Due</th></tr></thead>
                <tbody>
                  {d.enrollments.map((e, i) => (
                    <tr key={i}><td>{shortLabel(e.date)}</td><td>{e.sNo || "—"}</td><td><b>{e.student || "—"}</b>{admin && e.phone && <small className="cp-sub">{e.phone}</small>}</td><td>{e.program}</td><td>{e.closedBy}</td><td>{e.pymtStatus || "—"}</td><td className="n">{inr(e.programFee)}</td><td className="n"><b>{inr(e.received)}</b></td><td className="n">{inr(e.due)}</td></tr>
                  ))}
                  {!d.enrollments.length && <tr><td colSpan={9} className="ld-small">No enrollments are tagged to this {d.other ? "group" : "closer"} in this period.</td></tr>}
                  {!!d.enrollments.length && <tr className="team"><td colSpan={6}>Total ({d.enrollments.length})</td><td className="n">{inr(d.enrollments.reduce((s, e) => s + e.programFee, 0))}</td><td className="n">{inr(d.enrollments.reduce((s, e) => s + e.received, 0))}</td><td className="n">{inr(d.enrollments.reduce((s, e) => s + e.due, 0))}</td></tr>}
                </tbody>
              </table></div>
            )}
            {tab === "leads" && (
              <div className="table-wrap ld-flush cp-detail-table"><table className="table pf-table cp-table">
                <thead><tr><th>Assigned</th><th>Lead</th>{admin && <th>Phone</th>}<th>Workshop</th><th>Connected</th><th className="n">Calls</th><th>Last status</th></tr></thead>
                <tbody>
                  {d.leads.map((l, i) => <tr key={i}><td>{shortLabel(l.date)}</td><td><b>{l.name}</b></td>{admin && <td>{l.phone}</td>}<td>{l.workshop || "—"}</td><td>{l.connected ? <span className="ld-ontime">Yes</span> : <span className="cp-zero">No</span>}</td><td className="n">{l.calls}</td><td>{l.lastStatus || "—"}</td></tr>)}
                  {!d.leads.length && <tr><td colSpan={admin ? 7 : 6} className="ld-small">No leads were assigned in this period.</td></tr>}
                </tbody>
              </table></div>
            )}
            <details className="pf-how" style={{ marginTop: 12 }}>
              <summary>Numbers don't match your own list? Check these</summary>
              <ul>
                <li><b>Period</b>: {d.from} → {d.to} (IST). An enrollment counts on the day in the sheet's “Enrolled On Date” column.</li>
                <li><b>Name match</b>: the sheet's “Closed By” must be this person's name (or their unique first name). {d.closedByNames.length > 0 && <>Names found here: <b>{d.closedByNames.join(", ")}</b>.</>} A different spelling goes to “Not matched to a closer” — an admin can map it in Settings → Closer names.</li>
                <li><b>Left out of the revenue sheet import</b>: {d.excluded ? <>duplicates <b>{d.excluded.duplicate || 0}</b> · blocklist <b>{d.excluded.blocklist || 0}</b> · test entries <b>{d.excluded.testEntry || 0}</b> · no name <b>{d.excluded.noFirstName || 0}</b> · bad date <b>{d.excluded.badDate || 0}</b> (of {d.totalSheetRows} sheet rows).</> : "not available yet."} A repeat of the same email / phone for the same programme counts once.</li>
                <li><b>Amount</b>: “Received” is the sheet's “Amount Received” for that row. Last read from the sheet: {d.revenueSync ? new Date(d.revenueSync).toLocaleString("en-IN") : "never"}.</li>
              </ul>
            </details>
          </>
        )}
      </div>
    </div>
  );
}

export default function CloserPerformance() {
  const { toast, who, admin } = useLeads();
  const [open, setOpen] = useState(null); // { target, label } — the closer whose details are open
  const [mode, setMode] = useState("week"); // "week" | "month"
  const [week, setWeek] = useState(""); // "" = this week / this month (any date inside the period otherwise)
  const [d, setD] = useState(null);
  const [metric, setMetric] = useState("received");
  const load = useCallback((w, m) => {
    api.ldCloserPerformance(w, m).then(setD).catch((e) => { toast(e.message, "bad"); setD((p) => p || { failed: true }); });
  }, []);
  useEffect(() => { load(week, mode); }, [week, mode, load]);
  const go = (w) => { setD(null); setWeek(w); };
  const switchTo = (m) => { if (m === mode) return; setD(null); setWeek(""); setMode(m); };
  const isMonth = mode === "month", unit = isMonth ? "month" : "week", Unit = isMonth ? "Month" : "Week";
  const head = <PageHeader title="Closer Performance" subtitle={isMonth ? "Leads assigned, connected, converted and revenue generated — for every closer, month by month" : "Leads assigned, connected, converted and revenue generated — for every closer, week by week (Tuesday to Monday)"} />;
  if (!d) return <div className="page">{head}<PageLoader /></div>;
  if (d.failed) return <div className="page">{head}<div className="ld-empty">Could not load the closer performance. <button type="button" className="link-btn" onClick={() => { setD(null); load(week, mode); }}>Try again</button></div></div>;

  const t = d.team, o = d.other, me = String(who || "").trim().toLowerCase();
  const [, mLabel, fmt] = METRICS.find((m) => m[0] === metric);
  const cell = (x) => { const v = x[metric]; return v ? fmt(v) : <span className="cp-zero">–</span>; };
  const maxMoney = Math.max(1, ...d.rows.map((r) => r.received));
  const metricPills = (
    <div className="pf-bar" style={{ margin: "0 0 10px" }}>
      {METRICS.map(([k, label]) => <button key={k} type="button" className={"pf-pill" + (metric === k ? " on" : "")} onClick={() => setMetric(k)}>{label}</button>)}
    </div>
  );

  return (
    <div className="page">
      {head}
      <div className="pf-bar" style={{ marginBottom: 8 }}>
        <button type="button" className={"pf-pill" + (!isMonth ? " on" : "")} onClick={() => switchTo("week")}>Weekly Performance</button>
        <button type="button" className={"pf-pill" + (isMonth ? " on" : "")} onClick={() => switchTo("month")}>Monthly Performance</button>
      </div>
      <div className="pf-bar">
        <button type="button" className="pf-pill" onClick={() => go(d.prevWeek)}>← Previous {unit}</button>
        <button type="button" className={"pf-pill" + (d.isCurrent ? " on" : "")} onClick={() => go("")}>This {unit}</button>
        <button type="button" className="pf-pill" disabled={!d.nextWeek} style={d.nextWeek ? undefined : { opacity: 0.45, cursor: "default" }} onClick={() => d.nextWeek && go(d.nextWeek)}>Next {unit} →</button>
        <span className="pf-meta">
          <span><b>{isMonth ? monthLabel(d.from) : weekLabel(d.from, d.to)}</b> (IST){d.isCurrent ? " · in progress" : ""}</span>
          <button type="button" className="ld-btn" onClick={() => { setD(null); load(week, mode); }}>Refresh</button>
        </span>
      </div>
      {!d.revenueReady && <div className="ld-regs" style={{ marginBottom: 12 }}>The revenue sheet has not been read yet, so <b>Converted</b> and <b>Revenue Gen</b> show 0 until it syncs.</div>}

      <Stats items={[
        ["Leads assigned", num(t.assigned), "accent", `handed to closers this ${unit}`],
        ["Connected", num(t.reached), "good", `${pc(t.reachedPct)} of assigned`],
        ["Converted", num(t.converted), "good", t.assigned ? `${pc(t.convertedPct)} of assigned` : `enrollments this ${unit}`],
        ["Revenue Gen", lakh(t.received), "good", `${lakh(t.fee)} programme fee`],
      ]} />

      {open && <CloserDetail target={open.target} week={week || d.from} mode={mode} label={`${open.label} · ${isMonth ? monthLabel(d.from) : weekLabel(d.from, d.to)}`} admin={admin} onClose={() => setOpen(null)} />}
      <Panel title={`Closers — this ${unit}`}>
        <p className="ld-small" style={{ margin: "0 0 10px" }}><b>Click any closer</b> to see every enrollment and lead behind their numbers, and download the list to cross-check. {d.reachedNote}. Converted and Revenue Gen are the enrollments tagged to the closer (“Closed By”) in the revenue sheet, counted on the day they enrolled.</p>
        <div className="table-wrap ld-flush"><table className="table pf-table cp-table">
          <thead><tr><th>#</th><th>Closer</th><th className="n">Assigned</th><th className="n">Connected</th><th className="n">Connected %</th><th className="n">Converted</th><th className="n">Converted %</th><th className="n">Revenue Gen</th><th className="n">Programme fee</th></tr></thead>
          <tbody>
            {d.rows.map((r, i) => (
              <tr key={r.name} className={r.name.toLowerCase() === me ? "cp-me" : ""}>
                <td>{i + 1}</td>
                <td><button type="button" className="cp-name cp-open" onClick={() => setOpen({ target: r.name, label: r.name })} title="Click to see every enrollment and lead behind these numbers"><span className="avatar" style={avatarStyleFromString(r.name)}>{initials(r.name)}</span><b>{r.name}</b>{r.name.toLowerCase() === me && <em> (you)</em>}<span className="cp-chev">View all ›</span></button></td>
                <td className="n">{num(r.assigned)}</td><td className="n">{num(r.reached)}</td><td className="n">{pc(r.reachedPct)}</td>
                <td className="n">{num(r.converted)}</td><td className="n">{pc(r.convertedPct)}</td>
                <td className="n"><b>{inr(r.received)}</b><i className="cp-bar" style={{ width: Math.round((r.received / maxMoney) * 100) + "%" }} /></td>
                <td className="n">{inr(r.fee)}</td>
              </tr>
            ))}
            {!d.rows.length && <tr><td colSpan={9} className="ld-small">No closers yet.</td></tr>}
            {o && <tr className="cp-other"><td /><td title={o.names.join(", ")}><button type="button" className="cp-name cp-open" onClick={() => setOpen({ target: "__other", label: "Not matched to a closer" })}>Not matched to a closer <span className="ld-small">({o.names.slice(0, 3).join(", ")}{o.names.length > 3 ? " …" : ""})</span><span className="cp-chev">View all ›</span></button></td><td className="n">—</td><td className="n">—</td><td className="n">—</td><td className="n">{num(o.converted)}</td><td className="n">—</td><td className="n">{inr(o.received)}</td><td className="n">{inr(o.fee)}</td></tr>}
            <tr className="team"><td /><td>Team</td><td className="n">{num(t.assigned)}</td><td className="n">{num(t.reached)}</td><td className="n">{pc(t.reachedPct)}</td><td className="n">{num(t.converted)}</td><td className="n">{pc(t.convertedPct)}</td><td className="n">{inr(t.received)}</td><td className="n">{inr(t.fee)}</td></tr>
          </tbody>
        </table></div>
      </Panel>

      <Panel title={`Day by day — this ${unit}`}>
        {metricPills}
        <div className="table-wrap ld-flush"><table className="table pf-table cp-table">
          <thead><tr><th>Closer</th>{d.days.map((day) => <th key={day} className={"n" + (day === d.today ? " cp-today" : "")}>{dayLabel(day)}</th>)}<th className="n">{Unit}</th></tr></thead>
          <tbody>
            {d.rows.map((r) => (
              <tr key={r.name} className={r.name.toLowerCase() === me ? "cp-me" : ""}>
                <td><b>{r.name}</b></td>{r.perDay.map((x, i) => <td key={i} className={"n" + (d.days[i] === d.today ? " cp-today" : "")}>{cell(x)}</td>)}<td className="n"><b>{cell(r)}</b></td>
              </tr>
            ))}
            {o && <tr className="cp-other"><td>Not matched to a closer</td>{o.perDay.map((x, i) => <td key={i} className={"n" + (d.days[i] === d.today ? " cp-today" : "")}>{metric === "assigned" || metric === "reached" ? <span className="cp-zero">–</span> : cell(x)}</td>)}<td className="n">{metric === "assigned" || metric === "reached" ? "–" : cell(o)}</td></tr>}
            <tr className="team"><td>Team</td>{t.perDay.map((x, i) => <td key={i} className={"n" + (d.days[i] === d.today ? " cp-today" : "")}>{cell(x)}</td>)}<td className="n">{cell(t)}</td></tr>
          </tbody>
        </table></div>
      </Panel>

      <Panel title={isMonth ? "Last months" : "Last weeks (Tuesday → Monday)"}>
        <p className="ld-small" style={{ margin: "0 0 10px" }}>Showing: <b>{mLabel}</b> — change it with the buttons above the day-by-day table. {isMonth ? "Each column is one calendar month." : "Each column is one week, named by its Tuesday."}</p>
        <div className="table-wrap ld-flush"><table className="table pf-table cp-table">
          <thead><tr><th>Closer</th>{d.periodStarts.map((w, i) => <th key={w} className={"n" + (w === d.from ? " cp-today" : "")} title={isMonth ? monthLabel(w) : weekLabel(w, d.periodEnds[i])}>{isMonth ? monthShort(w) : shortLabel(w)}</th>)}</tr></thead>
          <tbody>
            {d.rows.map((r) => (
              <tr key={r.name} className={r.name.toLowerCase() === me ? "cp-me" : ""}>
                <td><b>{r.name}</b></td>{r.history.map((x, i) => <td key={i} className={"n" + (d.periodStarts[i] === d.from ? " cp-today" : "")}>{cell(x)}</td>)}
              </tr>
            ))}
            <tr className="team"><td>Team</td>{t.history.map((x, i) => <td key={i} className={"n" + (d.periodStarts[i] === d.from ? " cp-today" : "")}>{cell(x)}</td>)}</tr>
          </tbody>
        </table></div>
      </Panel>
    </div>
  );
}
