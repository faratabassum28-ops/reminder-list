import React, { useCallback, useEffect, useState } from "react";
import PageHeader from "../../components/PageHeader.jsx";
import PageLoader from "../../components/PageLoader.jsx";
import { api } from "../api.js";
import { avatarStyleFromString, initials } from "../../utils/colorFromString.js";
import { useLeads } from "../LeadsContext.jsx";
import { Stats, Panel } from "../ui.jsx";

// Closer performance — everybody on the team can see it. Weeks run TUESDAY to MONDAY.
// assigned = leads handed to the closer · connected = somebody picked up · converted / money = enrollments tagged to the closer in the revenue sheet.

const inr = (n) => "₹" + Number(n || 0).toLocaleString("en-IN", { maximumFractionDigits: 0 });
const lakh = (n) => (n >= 1e5 ? "₹" + (n / 1e5).toFixed(2) + " L" : inr(n));
const pc = (v) => (v == null ? "—" : v + "%");
const num = (n) => Number(n || 0).toLocaleString("en-IN");
const dayLabel = (ymd) => new Date(ymd + "T00:00:00Z").toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const shortLabel = (ymd) => new Date(ymd + "T00:00:00Z").toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
const weekLabel = (from, to) => `${dayLabel(from)} → ${dayLabel(to)}`;

// what the Day-by-day and Last-weeks tables can show
const METRICS = [
  ["received", "Money made", (v) => lakh(v)],
  ["converted", "Converted", num],
  ["assigned", "Leads assigned", num],
  ["reached", "Connected", num],
];

export default function CloserPerformance() {
  const { toast, who } = useLeads();
  const [week, setWeek] = useState(""); // "" = this week
  const [d, setD] = useState(null);
  const [metric, setMetric] = useState("received");
  const load = useCallback((w) => {
    api.ldCloserPerformance(w).then(setD).catch((e) => { toast(e.message, "bad"); setD((p) => p || { failed: true }); });
  }, []);
  useEffect(() => { load(week); }, [week, load]);
  const go = (w) => { setD(null); setWeek(w); };

  const head = <PageHeader title="Closer Performance" subtitle="Leads assigned, connected, converted and money made — for every closer, week by week (Tuesday to Monday)" />;
  if (!d) return <div className="page">{head}<PageLoader /></div>;
  if (d.failed) return <div className="page">{head}<div className="ld-empty">Could not load the closer performance. <button type="button" className="link-btn" onClick={() => { setD(null); load(week); }}>Try again</button></div></div>;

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
      <div className="pf-bar">
        <button type="button" className="pf-pill" onClick={() => go(d.prevWeek)}>← Previous week</button>
        <button type="button" className={"pf-pill" + (d.isCurrent ? " on" : "")} onClick={() => go("")}>This week</button>
        <button type="button" className="pf-pill" disabled={!d.nextWeek} style={d.nextWeek ? undefined : { opacity: 0.45, cursor: "default" }} onClick={() => d.nextWeek && go(d.nextWeek)}>Next week →</button>
        <span className="pf-meta">
          <span><b>{weekLabel(d.from, d.to)}</b> (IST){d.isCurrent ? " · in progress" : ""}</span>
          <button type="button" className="ld-btn" onClick={() => { setD(null); load(week); }}>Refresh</button>
        </span>
      </div>
      {!d.revenueReady && <div className="ld-regs" style={{ marginBottom: 12 }}>The revenue sheet has not been read yet, so <b>Converted</b> and <b>Money made</b> show 0 until it syncs.</div>}

      <Stats items={[
        ["Leads assigned", num(t.assigned), "accent", "handed to closers this week"],
        ["Connected", num(t.reached), "good", `${pc(t.reachedPct)} of assigned`],
        ["Converted", num(t.converted), "good", t.assigned ? `${pc(t.convertedPct)} of assigned` : "enrollments this week"],
        ["Money made", lakh(t.received), "good", `${lakh(t.fee)} programme fee`],
      ]} />

      <Panel title="Closers — this week">
        <p className="ld-small" style={{ margin: "0 0 10px" }}>{d.reachedNote}. Converted and money are the enrollments tagged to the closer (“Closed By”) in the revenue sheet, counted on the day they enrolled.</p>
        <div className="table-wrap ld-flush"><table className="table pf-table cp-table">
          <thead><tr><th>#</th><th>Closer</th><th className="n">Assigned</th><th className="n">Connected</th><th className="n">Connected %</th><th className="n">Converted</th><th className="n">Converted %</th><th className="n">Money made</th><th className="n">Programme fee</th></tr></thead>
          <tbody>
            {d.rows.map((r, i) => (
              <tr key={r.name} className={r.name.toLowerCase() === me ? "cp-me" : ""}>
                <td>{i + 1}</td>
                <td><span className="cp-name"><span className="avatar" style={avatarStyleFromString(r.name)}>{initials(r.name)}</span><b>{r.name}</b>{r.name.toLowerCase() === me && <em> (you)</em>}</span></td>
                <td className="n">{num(r.assigned)}</td><td className="n">{num(r.reached)}</td><td className="n">{pc(r.reachedPct)}</td>
                <td className="n">{num(r.converted)}</td><td className="n">{pc(r.convertedPct)}</td>
                <td className="n"><b>{inr(r.received)}</b><i className="cp-bar" style={{ width: Math.round((r.received / maxMoney) * 100) + "%" }} /></td>
                <td className="n">{inr(r.fee)}</td>
              </tr>
            ))}
            {!d.rows.length && <tr><td colSpan={9} className="ld-small">No closers yet.</td></tr>}
            {o && <tr className="cp-other"><td /><td title={o.names.join(", ")}>Not matched to a closer <span className="ld-small">({o.names.slice(0, 3).join(", ")}{o.names.length > 3 ? " …" : ""})</span></td><td className="n">—</td><td className="n">—</td><td className="n">—</td><td className="n">{num(o.converted)}</td><td className="n">—</td><td className="n">{inr(o.received)}</td><td className="n">{inr(o.fee)}</td></tr>}
            <tr className="team"><td /><td>Team</td><td className="n">{num(t.assigned)}</td><td className="n">{num(t.reached)}</td><td className="n">{pc(t.reachedPct)}</td><td className="n">{num(t.converted)}</td><td className="n">{pc(t.convertedPct)}</td><td className="n">{inr(t.received)}</td><td className="n">{inr(t.fee)}</td></tr>
          </tbody>
        </table></div>
      </Panel>

      <Panel title="Day by day — this week">
        {metricPills}
        <div className="table-wrap ld-flush"><table className="table pf-table cp-table">
          <thead><tr><th>Closer</th>{d.days.map((day) => <th key={day} className={"n" + (day === d.today ? " cp-today" : "")}>{dayLabel(day)}</th>)}<th className="n">Week</th></tr></thead>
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

      <Panel title="Last weeks (Tuesday → Monday)">
        <p className="ld-small" style={{ margin: "0 0 10px" }}>Showing: <b>{mLabel}</b> — change it with the buttons above the day-by-day table. Each column is one week, named by its Tuesday.</p>
        <div className="table-wrap ld-flush"><table className="table pf-table cp-table">
          <thead><tr><th>Closer</th>{d.weekStarts.map((w) => <th key={w} className={"n" + (w === d.from ? " cp-today" : "")} title={weekLabel(w, new Date(new Date(w + "T00:00:00Z").getTime() + 6 * 864e5).toISOString().slice(0, 10))}>{shortLabel(w)}</th>)}</tr></thead>
          <tbody>
            {d.rows.map((r) => (
              <tr key={r.name} className={r.name.toLowerCase() === me ? "cp-me" : ""}>
                <td><b>{r.name}</b></td>{r.history.map((x, i) => <td key={i} className={"n" + (d.weekStarts[i] === d.from ? " cp-today" : "")}>{cell(x)}</td>)}
              </tr>
            ))}
            <tr className="team"><td>Team</td>{t.history.map((x, i) => <td key={i} className={"n" + (d.weekStarts[i] === d.from ? " cp-today" : "")}>{cell(x)}</td>)}</tr>
          </tbody>
        </table></div>
      </Panel>
    </div>
  );
}
