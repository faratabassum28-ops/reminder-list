import React, { useCallback, useEffect, useMemo, useState } from "react";
import PageHeader from "../../components/PageHeader.jsx";
import PageLoader from "../../components/PageLoader.jsx";
import { api } from "../api.js";
import { avatarStyleFromString, initials } from "../../utils/colorFromString.js";
import { useLeads } from "../LeadsContext.jsx";
import { Panel, Empty } from "../ui.jsx";
import { downloadCsv, pc } from "../leadUtils.js";

// ---------------------------------------------------------------------------
// TEAM HUB — assignments + reports + performance in ONE place, with one set of filters.
//   Pick a period · pick Daily or Weekly comparison · pick a person · pick what to compare.
// Everything on the page follows those four choices.
// ---------------------------------------------------------------------------
const IST = 330 * 60000;
const ymd = (ms) => new Date(ms + IST).toISOString().slice(0, 10);
const addDays = (s, n) => new Date(Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10) + n)).toISOString().slice(0, 10);
const tuesday = (s) => addDays(s, -((new Date(s + "T00:00:00Z").getUTCDay() - 2 + 7) % 7)); // the team's week: Tuesday → Monday
const PRESETS = [
  ["today", "Today", (t) => [t, t]],
  ["yesterday", "Yesterday", (t) => [addDays(t, -1), addDays(t, -1)]],
  ["week", "This week", (t) => [tuesday(t), t]],
  ["lastweek", "Last week", (t) => [addDays(tuesday(t), -7), addDays(tuesday(t), -1)]],
  ["month", "This month", (t) => [t.slice(0, 8) + "01", t]],
  ["last30", "Last 30 days", (t) => [addDays(t, -29), t]],
];
// what can be compared (every one of these is in each day / week bucket)
const METRICS = [
  ["calls", "Calls made", "calls logged", false],
  ["assigned", "Leads assigned", "leads handed out", false],
  ["enrolled", "Already enrolled", "calls ending “Already enrolled”", false],
  ["onTimePct", "On-time %", "of calls due, made on time", true],
  ["missed", "Missed", "due and still not called", false],
  ["score", "Score", "out of 100", false],
];
const STAGES = [["untouched", "Not called yet", "#94a3b8"], ["noAnswer", "No answer", "#f59e0b"], ["callback", "Call later", "#6366f1"], ["badNumber", "Wrong / invalid", "#a16207"], ["notInterested", "Not interested", "#ef4444"], ["connected", "Already enrolled", "#10b981"]];
const RATING = { excellent: "Excellent", good: "Good", fair: "Fair", poor: "Needs work", none: "No tasks due" };
const lab = (k) => new Date(k + "-01").toLocaleDateString("en-IN", { month: "short", year: "2-digit" });
const dShort = (k, o = {}) => new Date(k + "T00:00:00Z").toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC", ...o });
const val = (x, m) => (x ? x[m] : null);
const show = (v, m) => (v == null ? "–" : m === "onTimePct" ? v + "%" : v);

// ▲ 12% / ▼ 3 pp against the period before (green = better, red = worse; "missed" is better when it goes DOWN)
function Delta({ now, before, pp, lowerIsBetter }) {
  if (now == null || before == null || (!pp && !before && !now)) return <span className="hub-delta flat">–</span>;
  const v = pp ? Math.round((now - before) * 10) / 10 : before ? Math.round(((now - before) / before) * 100) : now ? 100 : 0;
  if (!v) return <span className="hub-delta flat">no change</span>;
  const good = lowerIsBetter ? v < 0 : v > 0;
  return <span className={"hub-delta " + (good ? "up" : "down")}>{v > 0 ? "▲" : "▼"} {Math.abs(v)}{pp ? " pp" : "%"}</span>;
}

function Kpi({ label, now, before, value, hint, pp, lower, tone }) {
  return (
    <div className={"hub-kpi" + (tone ? " " + tone : "")}>
      <span className="hub-kpi-label">{label}</span>
      <b>{value ?? now ?? "–"}</b>
      <span className="hub-kpi-foot"><Delta now={now} before={before} pp={pp} lowerIsBetter={lower} /><small>{hint}</small></span>
    </div>
  );
}

export default function TeamHub() {
  const { toast } = useLeads();
  const [range, setRange] = useState(null), [preset, setPreset] = useState("week"), [gran, setGran] = useState("day");
  const [who, setWho] = useState("all"), [metric, setMetric] = useState("calls");
  const [hub, setHub] = useState(null), [asg, setAsg] = useState(null), [rep, setRep] = useState(null);
  const today = hub?.today || ymd(Date.now());

  const load = useCallback((r, g) => {
    const [a, b] = r || PRESETS[2][2](ymd(Date.now()));
    api.ldTeamHub(a, b, g).then(setHub).catch((e) => toast(e.message, "bad"));
    api.ldAssignments(a, b).then(setAsg).catch(() => {});
  }, []);
  useEffect(() => { setHub(null); load(range, gran); }, [range, gran, load]);
  useEffect(() => { api.ldReports(6).then(setRep).catch(() => {}); }, []);

  const pick = (k, fn) => { setPreset(k); setRange(fn(today)); };
  const custom = (i, v) => { if (!v) return; const r = range || [hub.from, hub.to], n = i ? [r[0], v] : [v, r[1]]; if (n[1] < n[0]) n[i ? 0 : 1] = v; setPreset("custom"); setRange(n); };

  const rows = hub?.rows || [];
  const sel = who === "all" ? null : rows.find((r) => r.name === who);
  const cur = sel ? sel.total : hub?.team.total, prev = sel ? sel.prev : hub?.team.prev, series = sel ? sel.series : hub?.team.series;
  const [, mLabel, mHint, mPct] = METRICS.find((m) => m[0] === metric);
  const unit = gran === "week" ? "week" : "day";
  const max = useMemo(() => Math.max(1, ...rows.flatMap((r) => r.series.map((s) => val(s, metric) || 0)), ...(series || []).map((s) => val(s, metric) || 0)), [rows, series, metric]);
  const asgBy = useMemo(() => new Map((asg?.rows || []).map((r) => [r.name.toLowerCase(), r])), [asg]);

  const colLabel = (b) => (gran === "week" ? dShort(b.from) : dShort(b.from, { weekday: "short", day: "numeric" }));
  const colTitle = (b) => (gran === "week" ? `${dShort(b.from)} → ${dShort(b.to)}` : dShort(b.from, { weekday: "long", day: "numeric", month: "short" }));
  const exportCsv = () => downloadCsv(`team-${hub.gran}-${hub.from}-${hub.to}.csv`, [
    ["Person", ...hub.buckets.map(colTitle), "Total (" + mLabel + ")", "Previous period"],
    ...rows.map((r) => [r.name, ...r.series.map((s) => val(s, metric) ?? ""), val(r.total, metric) ?? "", val(r.prev, metric) ?? ""]),
    ["Team", ...hub.team.series.map((s) => val(s, metric) ?? ""), val(hub.team.total, metric) ?? "", val(hub.team.prev, metric) ?? ""],
  ]);

  return (
    <div className="page hub">
      <PageHeader title="Team Hub" subtitle="Assignments, calls, on-time work and results — for everyone, in one place" />

      {/* ---------- one filter bar for the whole page ---------- */}
      <div className="hub-filters">
        <div className="hub-row">
          <span className="hub-lab">Period</span>
          {PRESETS.map(([k, label, fn]) => <button key={k} type="button" className={"pf-pill" + (preset === k ? " on" : "")} onClick={() => pick(k, fn)}>{label}</button>)}
          <span className="pf-dates">From <input type="date" value={hub?.from || ""} max={today} onChange={(e) => custom(0, e.target.value)} /> To <input type="date" value={hub?.to || ""} max={today} onChange={(e) => custom(1, e.target.value)} /></span>
        </div>
        <div className="hub-row">
          <span className="hub-lab">Compare by</span>
          <div className="hub-seg" role="tablist" aria-label="Daily or weekly">
            <button type="button" role="tab" aria-selected={gran === "day"} className={gran === "day" ? "on" : ""} onClick={() => setGran("day")}>Daily comparison</button>
            <button type="button" role="tab" aria-selected={gran === "week"} className={gran === "week" ? "on" : ""} onClick={() => setGran("week")}>Weekly comparison</button>
          </div>
          <span className="hub-lab">Person</span>
          <select value={who} onChange={(e) => setWho(e.target.value)} aria-label="Person"><option value="all">Whole team</option>{rows.map((r) => <option key={r.name}>{r.name}</option>)}</select>
          <span className="hub-lab">Measure</span>
          <select value={metric} onChange={(e) => setMetric(e.target.value)} aria-label="What to compare">{METRICS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
          <span className="pf-meta">
            {hub && <span>{hub.from === hub.to ? hub.from : `${hub.from} → ${hub.to}`} (IST){hub.inProgress ? " · in progress" : ""}{gran === "week" ? " · weeks run Tuesday → Monday" : ""}</span>}
            <button type="button" className="ld-btn" onClick={() => { setHub(null); load(range, gran); }}>Refresh</button>
          </span>
        </div>
      </div>

      {!hub ? <PageLoader /> : (
        <>
          {/* ---------- the headline numbers, each against the period just before ---------- */}
          <div className="hub-kpis">
            <Kpi label="Leads assigned" now={cur.assigned} before={prev.assigned} hint="handed out" tone="accent" />
            <Kpi label="Calls made" now={cur.calls} before={prev.calls} hint="logged" />
            <Kpi label="Already enrolled" now={cur.enrolled} before={prev.enrolled} hint={cur.calls ? pc(cur.enrolled, cur.calls) + " of calls" : "of calls"} tone="good" />
            <Kpi label="Done on time" now={cur.onTimePct} before={prev.onTimePct} pp value={cur.onTimePct == null ? "–" : cur.onTimePct + "%"} hint={`${cur.onTime} of ${cur.due} due`} tone="good" />
            <Kpi label="Missed" now={cur.missed} before={prev.missed} lower hint="still not called" tone={cur.missed ? "bad" : ""} />
            <Kpi label="Score" now={cur.score} before={prev.score} pp value={cur.score ?? "–"} hint={RATING[cur.rating]} />
          </div>
          <p className="ld-small hub-vs">▲▼ compare with the {Math.round((new Date(hub.to) - new Date(hub.from)) / 864e5) + 1} days just before ({dShort(hub.prevFrom)} → {dShort(hub.prevTo)}). Green is better, red is worse.</p>

          {/* ---------- daily / weekly comparison ---------- */}
          <Panel title={`${gran === "week" ? "Weekly" : "Daily"} comparison — ${mLabel}${sel ? " · " + sel.name : " · whole team"}`}
            actions={<button type="button" className="ld-btn" onClick={exportCsv}>⬇ Export table</button>}>
            <p className="ld-small" style={{ margin: "0 0 10px" }}>{mLabel}: {mHint}. Each column is one {unit}; the ▲▼ under it compares with the {unit} before.</p>
            <div className="hub-bars" role="img" aria-label={`${mLabel} per ${unit}`}>
              {hub.buckets.map((b, i) => {
                const v = val(series[i], metric), before = i ? val(series[i - 1], metric) : null;
                return (
                  <div key={b.from} className={"hub-bar" + (b.from <= today && today <= b.to ? " today" : "") + (b.future ? " future" : "")} title={`${colTitle(b)}: ${show(v, metric)}`}>
                    <em>{show(v, metric)}</em>
                    <span><i style={{ height: 4 + ((v || 0) / (mPct ? 100 : max)) * 120 }} /></span>
                    <small>{colLabel(b)}</small>
                    {i > 0 && !b.future ? <Delta now={v} before={before} pp={mPct} lowerIsBetter={metric === "missed"} /> : <span className="hub-delta flat">&nbsp;</span>}
                  </div>
                );
              })}
            </div>

            <div className="table-wrap ld-flush hub-heat"><table className="table pf-table">
              <thead><tr><th>Person</th>{hub.buckets.map((b) => <th key={b.from} className={"n" + (b.from <= today && today <= b.to ? " cp-today" : "")} title={colTitle(b)}>{colLabel(b)}</th>)}<th className="n">Total</th><th className="n">Before</th><th className="n">Change</th></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.name} className={r.name === who ? "cp-me" : ""}>
                    <td><button type="button" className="cp-name cp-open" onClick={() => setWho(r.name === who ? "all" : r.name)} title="Click to focus the page on this person"><span className="avatar" style={avatarStyleFromString(r.name)}>{initials(r.name)}</span><b>{r.name}</b></button></td>
                    {r.series.map((s, i) => { const v = val(s, metric); return <td key={i} className="n hub-cell" style={v ? { background: `rgba(13,148,136,${0.1 + 0.5 * Math.min(1, v / (mPct ? 100 : max))})` } : undefined}>{show(v, metric)}</td>; })}
                    <td className="n"><b>{show(val(r.total, metric), metric)}</b></td><td className="n">{show(val(r.prev, metric), metric)}</td>
                    <td className="n"><Delta now={val(r.total, metric)} before={val(r.prev, metric)} pp={mPct} lowerIsBetter={metric === "missed"} /></td>
                  </tr>
                ))}
                {!rows.length && <tr><td colSpan={hub.buckets.length + 4} className="ld-small">No activity in this period.</td></tr>}
                <tr className="team"><td>Team</td>{hub.team.series.map((s, i) => <td key={i} className="n">{show(val(s, metric), metric)}</td>)}<td className="n">{show(val(hub.team.total, metric), metric)}</td><td className="n">{show(val(hub.team.prev, metric), metric)}</td><td className="n"><Delta now={val(hub.team.total, metric)} before={val(hub.team.prev, metric)} pp={mPct} lowerIsBetter={metric === "missed"} /></td></tr>
              </tbody>
            </table></div>
          </Panel>

          {/* ---------- scoreboard: everything per person ---------- */}
          <Panel title="Who is doing what">
            <p className="ld-small" style={{ margin: "0 0 10px" }}>One line per person for the period. Click a name to focus the whole page on them.</p>
            <div className="table-wrap ld-flush"><table className="table pf-table hub-score">
              <thead><tr><th>Person</th><th className="n">Assigned</th><th className="n">Calls</th><th className="n">Enrolled</th><th className="n">Enrolled %</th><th className="n">Due</th><th className="n">On time</th><th className="n">Late</th><th className="n">Missed</th><th>Score</th><th className="n">vs before</th></tr></thead>
              <tbody>
                {rows.map((r) => {
                  const t = r.total;
                  return (
                    <tr key={r.name} className={r.name === who ? "cp-me" : ""}>
                      <td><button type="button" className="cp-name cp-open" onClick={() => setWho(r.name === who ? "all" : r.name)}><span className="avatar" style={avatarStyleFromString(r.name)}>{initials(r.name)}</span><span><b>{r.name}</b><small className="cp-sub">{r.admin ? "Admin" : "Caller"}</small></span></button></td>
                      <td className="n">{t.assigned}</td><td className="n"><b>{t.calls}</b></td><td className="n">{t.enrolled}</td><td className="n">{t.enrolledPct == null ? "–" : t.enrolledPct + "%"}</td>
                      <td className="n">{t.due}</td><td className={"n " + (t.onTime ? "pf-ok" : "pf-mute")}>{t.onTime}</td><td className="n">{t.late}</td><td className={"n " + (t.missed ? "pf-no" : "pf-mute")}>{t.missed}</td>
                      <td><div className="pf-perf"><span className="pf-meter"><i className={t.rating} style={{ width: (t.score ?? 0) + "%" }} /></span><span className="pf-score">{t.score ?? "–"}</span><span className={"pf-tag " + t.rating}>{RATING[t.rating]}</span></div></td>
                      <td className="n"><Delta now={t.calls} before={r.prev.calls} /></td>
                    </tr>
                  );
                })}
                <tr className="team"><td>Team</td><td className="n">{cur && hub.team.total.assigned}</td><td className="n">{hub.team.total.calls}</td><td className="n">{hub.team.total.enrolled}</td><td className="n">{hub.team.total.enrolledPct == null ? "–" : hub.team.total.enrolledPct + "%"}</td><td className="n">{hub.team.total.due}</td><td className="n">{hub.team.total.onTime}</td><td className="n">{hub.team.total.late}</td><td className="n">{hub.team.total.missed}</td><td><span className="pf-score">{hub.team.total.score ?? "–"}</span></td><td className="n"><Delta now={hub.team.total.calls} before={hub.team.prev.calls} /></td></tr>
              </tbody>
            </table></div>
          </Panel>

          {/* ---------- assignments: where each person's leads are right now ---------- */}
          <Panel title="Assignments — where each person's leads are right now">
            <p className="ld-small" style={{ margin: "0 0 10px" }}>Every lead a person currently owns, by how far it has got. “In period” = leads handed to them within the dates above.</p>
            {!asg ? <PageLoader /> : (
              <>
                <div className="hub-stage-key">{STAGES.map(([k, l, c]) => <span key={k}><i style={{ background: c }} />{l}</span>)}</div>
                <div className="hub-people">
                  {asg.rows.filter((r) => (r.total > 0 || r.inRange > 0) && (who === "all" || r.name === who)).map((r) => (
                    <div key={r.name} className="hub-person">
                      <div className="hub-person-top">
                        <span className="avatar" style={avatarStyleFromString(r.name)}>{initials(r.name)}</span>
                        <div><b>{r.name}</b><small>{r.inRange} assigned in period · {r.total} owned · {r.contactPct == null ? "–" : r.contactPct + "%"} contacted</small></div>
                        <span className={"as-pill as-pill-" + (r.health === "good" ? "good" : r.health === "idle" ? "idle" : "bad")}>{r.health === "good" ? "On track" : r.health === "idle" ? "No leads" : "Needs attention"}</span>
                      </div>
                      <div className="as-funnel" role="img" aria-label="Where this person's leads are">{STAGES.map(([k, l, c]) => r[k] > 0 && <i key={k} title={`${l}: ${r[k]}`} style={{ width: (r[k] / r.total) * 100 + "%", background: c }} />)}</div>
                      <div className="hub-person-nums">{STAGES.map(([k, l, c]) => <span key={k} className={r[k] ? "" : "zero"} title={l}><i style={{ background: c }} />{r[k]}</span>)}
                        {r.overdue > 0 && <em className="as-alert">⏰ {r.overdue} overdue</em>}{r.stale > 0 && <em className="as-alert">📵 {r.stale} untouched 24 h+</em>}</div>
                    </div>
                  ))}
                  {!asg.rows.some((r) => r.total > 0) && <Empty>No leads are assigned to anyone yet.</Empty>}
                </div>
                {asg.unassigned.total > 0 && <div className="ld-callout bad" style={{ marginTop: 10 }}><b>{asg.unassigned.total}</b> lead{asg.unassigned.total === 1 ? " is" : "s are"} waiting for an owner — assign them from the Sales page.</div>}
              </>
            )}
          </Panel>

          <div className="ld-grid2">
            <Panel title="What happened on the calls">
              {Object.keys(hub.outcomes).length ? (() => {
                const tot = Object.values(hub.outcomes).reduce((a, b) => a + b, 0);
                return Object.entries(hub.outcomes).sort((a, b) => b[1] - a[1]).map(([k, v]) => (
                  <div key={k} className="ld-bar"><span className="ld-bar-label">{k}</span><div className="ld-track"><i className="ld-fill-good" style={{ width: (v / tot) * 100 + "%" }} /></div><span className="ld-bar-num">{v} ({pc(v, tot)})</span></div>
                ));
              })() : <Empty>No calls logged in this period.</Empty>}
            </Panel>
            <Panel title="Month by month">
              {rep?.months?.length ? (
                <div className="table-wrap ld-flush"><table className="table">
                  <thead><tr><th>Month</th><th className="n">Leads</th><th className="n">Calls</th><th className="n">Enrolled</th><th className="n">Enrolled %</th></tr></thead>
                  <tbody>{rep.months.map((x) => <tr key={x.month}><td><b>{lab(x.month)}</b></td><td className="n">{x.leads}</td><td className="n">{x.calls}</td><td className="n">{x.connected}</td><td className="n">{pc(x.connected, x.leads)}</td></tr>)}</tbody>
                </table></div>
              ) : <Empty>No months to show yet.</Empty>}
            </Panel>
          </div>

          <details className="pf-how hub-how">
            <summary>How to read this page</summary>
            <ul>
              <li><b>Period</b> is the dates you look at. <b>Compare by</b> splits it into days or into weeks (a week runs Tuesday → Monday, like Closer Performance). Weekly comparison always shows whole weeks.</li>
              <li><b>Assigned</b> — leads handed to the person. <b>Calls</b> — follow-up calls they logged. <b>Enrolled</b> — calls saved as “Already enrolled”.</li>
              <li><b>Due / On time / Late / Missed</b> — every follow-up has a due time: its planned time moved into working hours{hub.hours ? ` (${hub.hours.workStart} – ${hub.hours.workEnd})` : ""}. <b>On time</b> = called by then (+{hub.graceMin} min grace). <b>Late</b> = called after. <b>Missed</b> = due and still not called.</li>
              <li><b>Score</b> = (on time + half of late) ÷ due × 100. Excellent 85+, Good 70+, Fair 50+.</li>
              <li><b>▲ / ▼</b> compare with the period of the same length just before. For “Missed”, a ▼ is good news.</li>
              <li>Revenue and conversions per closer are on <b>Closer Performance</b>.</li>
            </ul>
          </details>
        </>
      )}
    </div>
  );
}
