import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useApi } from '../api.js';
import { Loading } from '../components.jsx';
import { fmtTime, fmtWhen, isAdmin, rolesOf, useAutoRefresh } from '../flowUi.js';
import { int, pct } from '../format.js';
import { useStaff } from '../staff.jsx';
import { scoped } from '../brand.js';

// ---------------------------------------------------------------- filters: quick buttons + a date picker (this page keeps its own, so Overview's choice is not disturbed)
const PRESETS = [['today', 'Today'], ['yesterday', 'Yesterday'], ['this_week', 'This week'], ['last_week', 'Last week'], ['this_month', 'This month']];
const todayIst = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const KEY = 'teamPerfFilters';
const loadSaved = () => { try { return JSON.parse(localStorage.getItem(scoped(KEY))) || {}; } catch { return {}; } };

function useTeamFilters() {
  const saved = loadSaved();
  const [window_, setWindow] = useState(PRESETS.some(([k]) => k === saved.window) || saved.window === 'custom' ? saved.window : 'today');
  const [from, setFrom] = useState(saved.from || '');
  const [to, setTo] = useState(saved.to || '');
  useEffect(() => { try { localStorage.setItem(scoped(KEY), JSON.stringify({ window: window_, from, to })); } catch { /* private mode: fine */ } }, [window_, from, to]);
  const custom = window_ === 'custom';
  const ready = !custom || (!!from && !!to && from <= to);
  const params = useMemo(() => (custom ? { window: 'custom', from, to } : { window: window_ }), [custom, window_, from, to]);
  const pick = (k) => setWindow(k);
  const pickFrom = (v) => { setWindow('custom'); setFrom(v); if (!to || to < v) setTo(v); }; // choosing one date alone shows that single day
  const pickTo = (v) => { setWindow('custom'); setTo(v); if (!from || from > v) setFrom(v); };
  return { window: window_, from, to, ready, params, pick, pickFrom, pickTo };
}

function FilterBar({ f, range, updated, onRefresh, busy }) {
  const max = todayIst();
  return (
    <div className="topbar tp-bar">
      <div className="tp-presets" role="tablist" aria-label="Time period">
        {PRESETS.map(([k, l]) => <button key={k} role="tab" aria-selected={f.window === k} className={f.window === k ? 'on' : ''} onClick={() => f.pick(k)}>{l}</button>)}
      </div>
      <div className={`tp-dates ${f.window === 'custom' ? 'on' : ''}`}>
        <label>From <input type="date" max={max} value={f.from || (range ? range.start : '')} onChange={(e) => e.target.value && f.pickFrom(e.target.value)} /></label>
        <label>To <input type="date" max={max} value={f.to || (range ? range.end : '')} onChange={(e) => e.target.value && f.pickTo(e.target.value)} /></label>
      </div>
      <span className="range">
        {range && <><b>{range.start === range.end ? range.start : `${range.start} to ${range.end}`}</b> (IST){range.partial ? ' · in progress' : ''}</>}
      </span>
      <span className="grow" />
      <span className="tp-updated" title="This page refreshes itself every minute">{busy ? 'Updating…' : updated ? `Updated ${fmtTime(updated)}` : ''}</span>
      <button className="btn ghost" onClick={onRefresh}>Refresh</button>
    </div>
  );
}

// ---------------------------------------------------------------- small pieces
const initials = (n) => String(n || '?').trim().split(/\s+/).slice(0, 2).map((s) => s[0]).join('').toUpperCase();
const HUES = ['#2a7f8e', '#6a55b3', '#c4661f', '#3b4a96', '#1c7c6c', '#a0507a', '#7a6a1f'];
const hueOf = (s) => HUES[[...String(s)].reduce((a, c) => a + c.charCodeAt(0), 0) % HUES.length];
const Avatar = ({ p }) => <span className="tp-av" style={{ background: hueOf(p.id) }} aria-hidden="true">{initials(p.name)}</span>;
const ROLE_SHORT = { confirmation: 'Confirmation', packing: 'Dispatch', admin: 'Admin' };
const Role = ({ p }) => { const rs = rolesOf(p); return rs.length ? <span className={`tp-role ${rs[0]}`}>{rs.map((r) => ROLE_SHORT[r]).join(' + ')}</span> : <span className="tp-role none">Former member</span>; };

function Kpi({ label, value, sub, tone, hint }) {
  return <div className={`sd-kpi tp-kpi ${tone || ''}`} title={hint}><div className="l"><span>{label}</span></div><b>{value}</b><small>{sub || ' '}</small></div>;
}

const GRADE = { excellent: 'Excellent', good: 'Good', fair: 'Needs improvement', poor: 'Poor', none: 'No tasks due' };
const Grade = ({ g }) => <span className={`tp-grade ${g}`}>{GRADE[g] || GRADE.none}</span>;
function ScoreBar({ score, grade }) {
  return (
    <span className="tp-scorebar" title={score == null ? 'Nothing was due in this period' : `${score} out of 100`}>
      <span className="track"><i className={grade} style={{ width: `${score == null ? 0 : Math.max(score, 2)}%` }} /></span>
      <b>{score == null ? '—' : score}</b>
    </span>
  );
}

// One stacked bar: on time / late / not done / still to do, as shares of the tasks in the row.
function Mix({ a }) {
  const total = a.onTime + a.late + a.missed + a.toDo;
  if (!total) return null;
  const seg = (n, cls, label) => (n > 0 ? <i className={cls} style={{ width: `${(n / total) * 100}%` }} title={`${label}: ${n}`} /> : null);
  return <span className="tp-mix" aria-hidden="true">{seg(a.onTime, 'on', 'On time')}{seg(a.late, 'late', 'Late')}{seg(a.missed, 'miss', 'Not done')}{seg(a.toDo, 'todo', 'Still to do')}</span>;
}

// ---------------------------------------------------------------- one person, expanded: where their tasks are due
function Areas({ name, areas }) {
  const rows = areas || [];
  if (!rows.length) return <div className="muted" style={{ padding: '10px 16px' }}>No tasks in this period.</div>;
  return (
    <div className="tp-areas">
      <p className="cap" style={{ margin: '0 0 8px' }}>Where {name}&apos;s tasks are due, in the period you picked.</p>
      <table className="sd-table">
        <thead><tr><th>Area</th><th>Split</th><th className="num">Due</th><th className="num">Completed</th><th className="num">Late</th><th className="num">Not done</th><th className="num">Still to do</th><th className="num">Score</th></tr></thead>
        <tbody>
          {rows.map((a) => (
            <tr key={a.key}>
              <td><b>{a.label}</b></td>
              <td><Mix a={a} /></td>
              <td className="num">{int(a.due)}</td>
              <td className="num good-text">{int(a.done)}</td>
              <td className={`num ${a.late ? 'warn-text' : ''}`}>{int(a.late)}</td>
              <td className={`num ${a.missed ? 'bad-text' : ''}`}>{int(a.missed)}</td>
              <td className="num">{int(a.toDo)}</td>
              <td className="num">{a.score == null ? '—' : `${a.score}/100`}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="cap tp-legend"><span className="sw on" /> On time <span className="sw late" /> Done late <span className="sw miss" /> Not done <span className="sw todo" /> Still to do</p>
    </div>
  );
}

// ---------------------------------------------------------------- working hours: first action, last action, span (from logged actions only)
const clockOf = (min) => (min == null ? '—' : `${((Math.floor(min / 60) + 11) % 12) + 1}:${String(min % 60).padStart(2, '0')} ${min < 720 ? 'am' : 'pm'}`);
const spanOf = (ms) => { if (ms == null) return '—'; const m = Math.round(ms / 60000); return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`; };
const dayLabel = (ymd) => new Date(`${ymd}T00:00:00+05:30`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });

function Daily({ name, days }) {
  if (!days.length) return <div className="muted" style={{ padding: '10px 16px' }}>No activity in this period.</div>;
  return (
    <div className="tp-areas">
      <p className="cap" style={{ margin: '0 0 8px' }}>{name}&apos;s first and last action on each day (newest first).</p>
      <table className="sd-table">
        <thead><tr><th>Day</th><th className="num">First action</th><th className="num">Last action</th><th className="num">First to last</th><th className="num">Actions</th></tr></thead>
        <tbody>
          {days.map((d) => (
            <tr key={d.date}>
              <td><b>{dayLabel(d.date)}</b></td>
              <td className="num">{fmtTime(d.first)}</td>
              <td className="num">{fmtTime(d.last)}</td>
              <td className="num">{spanOf(d.spanMs)}</td>
              <td className="num">{int(d.actions)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function WorkingHours({ people, mine, range, open, setOpen }) {
  const multi = !!range && range.start !== range.end; // one day: the real times; several days: averages, click a person for each day
  const rows = people.filter((p) => p.activity.days > 0 || (p.active && !isAdmin(p)))
    .sort((a, b) => b.activity.days - a.activity.days || a.name.localeCompare(b.name));
  const cols = multi ? 8 : 6;
  return (
    <>
      <h2 className="sd-h2">{mine ? 'Your working hours' : 'Working hours'}</h2>
      <p className="cap">{multi ? 'Averages over the days each person was active. Click a person to see every day.' : 'When each person did their first and last piece of work on this day.'} Worked out only from actions logged in the app (calls, confirmations, labels, packing, handover). The span is first to last action, so breaks are not taken out.</p>
      <div className="tablewrap"><table className="sd-table tp-hours-table">
        <thead><tr>
          <th>Person</th><th>Last login</th>{multi && <th className="num">Active days</th>}
          <th className="num">{multi ? 'Avg first action' : 'First action'}</th><th className="num">{multi ? 'Avg last action' : 'Last action'}</th>
          <th className="num" title="Time from the first to the last action. Breaks are not taken out.">{multi ? 'Avg first to last' : 'First to last'}</th><th className="num">Actions</th>{multi && <th />}
        </tr></thead>
        <tbody>
          {rows.length === 0 ? <tr><td colSpan={cols} className="muted">No activity in this period.</td></tr> : rows.map((p) => {
            const a = p.activity; const day = a.daily[0]; const none = a.days === 0;
            const isOpen = multi && open === `h:${p.id}`;
            const toggle = () => { if (multi && !none) setOpen(isOpen ? null : `h:${p.id}`); };
            return (
              <React.Fragment key={p.id}>
                <tr className={multi && !none ? `tp-clickrow ${isOpen ? 'open' : ''}` : ''} onClick={toggle} aria-expanded={multi && !none ? isOpen : undefined} tabIndex={multi && !none ? 0 : undefined} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } }}>
                  <td><span className="who"><Avatar p={p} /><span><b>{p.name}</b><Role p={p} /></span></span></td>
                  <td className="muted">{p.lastLoginAt ? fmtWhen(p.lastLoginAt) : 'Never'}</td>
                  {multi && <td className="num">{int(a.days)}</td>}
                  <td className="num">{none ? <span className="muted">No activity</span> : multi ? clockOf(a.avgFirstMin) : fmtTime(day.first)}</td>
                  <td className="num">{none ? '—' : multi ? clockOf(a.avgLastMin) : fmtTime(day.last)}</td>
                  <td className="num">{none ? '—' : spanOf(multi ? a.avgSpanMs : day.spanMs)}</td>
                  <td className="num">{int(p.total)}</td>
                  {multi && <td className="chev" aria-hidden="true">{none ? '' : isOpen ? '▴' : '▾'}</td>}
                </tr>
                {isOpen && <tr className="tp-detailrow"><td colSpan={cols}><Daily name={p.name} days={a.daily} /></td></tr>}
              </React.Fragment>
            );
          })}
        </tbody>
      </table></div>
    </>
  );
}

// ---------------------------------------------------------------- one department: team score and who is ahead
const MEDAL = { 1: 'gold', 2: 'silver', 3: 'bronze' };
function Department({ d, mine, open, setOpen }) {
  const t = d.team;
  return (
    <div className="tp-dept card">
      <div className="tp-dept-head">
        <h3>{d.label}</h3>
        <span className="tp-dept-score"><ScoreBar score={t.score} grade={t.grade} /><Grade g={t.grade} /></span>
      </div>
      <p className="tp-dept-sub">{int(t.due)} due · {int(t.done)} completed · {int(t.late + t.missed)} late{t.missed ? ` (${int(t.missed)} not done)` : ''}</p>
      {d.members.length === 0 ? <div className="muted" style={{ padding: '8px 0' }}>No tasks in this team for the period.</div> : (
        <ol className="tp-rank">
          {d.members.map((m) => {
            const key = `${d.key}:${m.id}`; const isOpen = open === key;
            return (
              <li key={m.id} className={isOpen ? 'open' : ''}>
                <button type="button" className="tp-rank-row" onClick={() => setOpen(isOpen ? null : key)} aria-expanded={isOpen}>
                  <span className={`tp-pos ${m.rank ? MEDAL[m.rank] || '' : 'none'}`}>{mine ? '' : m.rank || '–'}</span>
                  <span className="who"><Avatar p={m} /><b>{m.name}</b></span>
                  <ScoreBar score={m.score} grade={m.grade} />
                  <span className="tp-rank-n" title="Completed of due">{int(m.done)}<small> of {int(m.due)} done</small></span>
                  <span className={`tp-rank-n ${m.late + m.missed ? 'bad-text' : ''}`}>{int(m.late + m.missed)}<small> late</small></span>
                  <span className="chev" aria-hidden="true">{isOpen ? '▴' : '▾'}</span>
                </button>
                {isOpen && <Areas name={m.name} areas={m.areas} />}
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Confirmation team head to head
// Every column has a winner: highest wins, except Cancelled % where the lowest wins. Winners are marked only when two or more people can be compared.
function ConfirmCompare({ d, mine }) {
  const rows = d.members.filter((m) => m.conf && (m.conf.decisions > 0 || m.due > 0));
  const onTime = (x) => ({ v: x.due ? (x.onTime / x.due) * 100 : null, n: x.onTime, d: x.due });
  const cols = [
    { key: 'confirm', label: 'Confirmation %', hint: 'Orders won (confirmed or partial paid) ÷ orders decided', get: (m) => m.conf.confirmPct, high: true },
    { key: 'cod', label: 'COD → Partial %', hint: 'COD orders that paid part up front ÷ COD orders decided', get: (m) => m.conf.codPartialPct, high: true },
    { key: 'cancel', label: 'Cancelled %', hint: 'Orders cancelled ÷ orders decided (lower is better)', get: (m) => m.conf.cancelPct, high: false },
    { key: 'ontime', label: 'On-time %', hint: 'Calls done on time ÷ calls due in the period', get: (m) => onTime(m), high: true },
  ];
  const best = {};
  for (const c of cols) {
    const vals = rows.map((m) => c.get(m).v).filter((v) => v != null);
    best[c.key] = vals.length > 1 ? (c.high ? Math.max(...vals) : Math.min(...vals)) : null;
  }
  const scores = rows.map((m) => m.score).filter((v) => v != null);
  const bestScore = scores.length > 1 ? Math.max(...scores) : null;
  const Cell = ({ r, win }) => (
    <td className="num" title={r.d ? `${int(r.n)} of ${int(r.d)}` : 'No data in this period'}>
      <b className={win ? 'tp-best' : ''}>{r.v == null ? '—' : pct(r.v, 0)}</b>
      <small className="tp-sub">{r.d ? `${int(r.n)} of ${int(r.d)}` : ' '}</small>
    </td>
  );
  const t = d.team;
  return (
    <>
      <h2 className="sd-h2">{mine ? 'Your confirmation numbers' : 'Confirmation team: head to head'}</h2>
      <p className="cap">{mine ? 'How your confirmation calls are going.' : <>Compare the team on the four numbers that matter. The best in each column is marked <span className="tp-best">green</span>.</>}</p>
      <div className="tablewrap"><table className="sd-table tp-compare">
        <thead><tr><th>Person</th><th className="num">Orders decided</th>{cols.map((c) => <th key={c.key} className="num" title={c.hint}>{c.label}</th>)}<th className="num" title="Task score out of 100">Score</th></tr></thead>
        <tbody>
          {rows.length === 0 ? <tr><td colSpan={7} className="muted">No confirmation work in this period.</td></tr> : rows.map((m) => (
            <tr key={m.id}>
              <td><span className="who"><Avatar p={m} /><b>{m.name}</b></span></td>
              <td className="num"><b>{int(m.conf.decisions)}</b><small className="tp-sub">{int(m.conf.confirmed)} conf · {int(m.conf.partial)} partial · {int(m.conf.cancelled)} canc</small></td>
              {cols.map((c) => { const r = c.get(m); return <Cell key={c.key} r={r} win={best[c.key] != null && r.v === best[c.key]} />; })}
              <td className="num"><b className={bestScore != null && m.score === bestScore ? 'tp-best' : ''}>{m.score == null ? '—' : `${m.score}/100`}</b></td>
            </tr>
          ))}
          {rows.length > 1 && (
            <tr className="tp-total">
              <td><b>Team</b></td>
              <td className="num"><b>{int(t.conf.decisions)}</b></td>
              <Cell r={t.conf.confirmPct} /><Cell r={t.conf.codPartialPct} /><Cell r={t.conf.cancelPct} /><Cell r={onTime(t)} />
              <td className="num"><b>{t.score == null ? '—' : `${t.score}/100`}</b></td>
            </tr>
          )}
        </tbody>
      </table></div>
    </>
  );
}

// ---------------------------------------------------------------- the page
export default function TeamDashboard() {
  const { user } = useStaff();
  const mine = !!user && !isAdmin(user); // confirmation / packing logins: the server sends only their own numbers
  const f = useTeamFilters();
  const { data, error, loading, reload } = useApi('/desk/team-performance', f.params, f.ready);
  const [open, setOpen] = useState(null);
  const [stamp, setStamp] = useState(null);
  useAutoRefresh(reload, 60);
  useEffect(() => { if (data) setStamp(data.now); }, [data]);

  const tt = data && data.team.tasks;
  // Everyone who has tasks. Team members with a login are listed even at zero so an idle person is visible; admins only when they hold or did tasks.
  const rows = useMemo(() => (data ? data.people
    .filter((p) => p.tasks.due > 0 || p.tasks.assigned > 0 || p.tasks.toDo > 0 || (p.active && !isAdmin(p)))
    .sort((a, b) => (b.tasks.score ?? -1) - (a.tasks.score ?? -1) || b.tasks.due - a.tasks.due || a.name.localeCompare(b.name)) : []), [data]);
  const lateAll = tt ? tt.late + tt.missed : 0;

  return (
    <>
      <FilterBar f={f} range={data && data.range} updated={stamp} onRefresh={reload} busy={loading && !!data} />
      <div className="page tp-page">
        <h1>{mine ? 'My Performance' : 'Team Performance'}</h1>
        <p className="lede">{mine ? 'How your tasks are going: assigned, due, completed and late.' : <>Tasks assigned, due, completed and late for each person, with a score. Click a person to see where their tasks are due. Works from the <Link to="/orders/shopify-desk">Shopify desk</Link>.</>}</p>
        {!f.ready && <div className="banner">Pick both a “From” and a “To” date (the “To” date cannot be before “From”).</div>}
        <Loading error={error} loading={(loading && !data) || !f.ready}>
          {data && (
            <>
              <div className="sd-kpis tp-kpis">
                <Kpi label={mine ? 'Your score' : 'Score'} value={tt.score == null ? '—' : `${tt.score}/100`} sub={<Grade g={tt.grade} />} tone={tt.grade === 'excellent' || tt.grade === 'good' ? 'good' : tt.grade === 'none' ? '' : 'bad'} hint="Done on time earns 1 point, done late half a point, not done 0, divided by the tasks that were due" />
                <Kpi label="Assigned" value={int(tt.assigned)} sub="orders handed to people in this period" hint="Orders given to a person (auto-assign or by an admin) in this period" />
                <Kpi label="Due" value={int(tt.due)} sub="deadline fell in this period" hint="Follow-up calls and dispatch steps whose deadline fell in this period" />
                <Kpi label="Completed" value={int(tt.done)} sub={tt.due ? `${pct(tt.doneRate.v, 0)} of tasks due` : 'Nothing was due'} tone="good" hint="Tasks that were done, on time or late" />
                <Kpi label="Late" value={int(lateAll)} sub={`${int(tt.late)} done late · ${int(tt.missed)} not done${tt.unassignedMissed ? ` (${int(tt.unassignedMissed)} held by nobody)` : ''}`} tone={lateAll ? 'bad' : 'good'} hint="Done after the deadline, plus overdue tasks that are still open" />
              </div>

              <h2 className="sd-h2">{mine ? 'Your score by team' : 'Department scores'}</h2>
              <p className="cap">{mine ? 'Your numbers in each team you work in.' : 'Each team is scored on its own tasks and ranked by score, then by tasks due. Click a person to see where their tasks are due.'}</p>
              <div className="tp-depts">
                {data.departments.filter((d) => !mine || d.members.length > 0).map((d) => <Department key={d.key} d={d} mine={mine} open={open} setOpen={setOpen} />)}
              </div>

              {data.departments.filter((d) => d.key === 'confirmation' && (!mine || d.members.length > 0)).map((d) => <ConfirmCompare key={d.key} d={d} mine={mine} />)}

              <h2 className="sd-h2">{mine ? 'All your tasks' : 'Everyone'}</h2>
              <div className="tablewrap"><table className="sd-table tp-score-table">
                <thead><tr><th>Person</th><th>Score</th><th className="num">Assigned</th><th className="num">Due</th><th className="num">Completed</th><th className="num">Late</th><th className="num">Not done</th><th /></tr></thead>
                <tbody>
                  {rows.length === 0 ? <tr><td colSpan={8} className="muted">No tasks in this period. Pick another day, or check back once orders are assigned.</td></tr> : rows.map((p) => {
                    const isOpen = open === `p:${p.id}`;
                    return (
                      <React.Fragment key={p.id}>
                        <tr className={`tp-clickrow ${isOpen ? 'open' : ''}`} onClick={() => setOpen(isOpen ? null : `p:${p.id}`)} aria-expanded={isOpen} tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpen(isOpen ? null : `p:${p.id}`); } }}>
                          <td><span className="who"><Avatar p={p} /><span><b>{p.name}</b><Role p={p} /></span></span></td>
                          <td><ScoreBar score={p.tasks.score} grade={p.tasks.grade} /><Grade g={p.tasks.grade} /></td>
                          <td className="num">{int(p.tasks.assigned)}</td>
                          <td className="num">{int(p.tasks.due)}</td>
                          <td className="num good-text" title={p.tasks.due ? `${p.tasks.done} of ${p.tasks.due}` : ''}>{int(p.tasks.done)}</td>
                          <td className={`num ${p.tasks.late ? 'warn-text' : ''}`}>{int(p.tasks.late)}</td>
                          <td className={`num ${p.tasks.missed ? 'bad-text' : ''}`}>{int(p.tasks.missed)}</td>
                          <td className="chev" aria-hidden="true">{isOpen ? '▴' : '▾'}</td>
                        </tr>
                        {isOpen && <tr className="tp-detailrow"><td colSpan={8}><Areas name={p.name} areas={p.tasks.areas} /></td></tr>}
                      </React.Fragment>
                    );
                  })}
                  {rows.length > 1 && <tr className="tp-total"><td><b>Team</b></td><td><ScoreBar score={tt.score} grade={tt.grade} /></td><td className="num">{int(tt.assigned)}</td><td className="num">{int(tt.due)}</td><td className="num">{int(tt.done)}</td><td className="num">{int(tt.late)}</td><td className="num">{int(tt.missed)}</td><td /></tr>}
                </tbody>
              </table></div>

              <WorkingHours people={data.people} mine={mine} range={data.range} open={open} setOpen={setOpen} />

              <details className="tp-how">
                <summary>How is the score worked out?</summary>
                <ul>
                  <li><b>Due</b> = follow-up calls (FU1–FU3, Day 1–3) and dispatch steps (Generate label, manifest, packed, handover) whose deadline fell in the period.</li>
                  <li><b>Completed</b> = done, on time or late. <b>Late</b> = done after the deadline, for calls with 2 hours of grace; dispatch steps use the deadline set in Settings. <b>Not done</b> = overdue and still open.</li>
                  <li><b>Score</b> = (on time + half of late) ÷ tasks due × 100. Not done earns nothing. <b>Grades</b>: 90+ Excellent, 75–89 Good, 50–74 Needs improvement, below 50 Poor.</li>
                  <li>Tasks that are done belong to the person who did them. Open tasks belong to whoever holds the order; if nobody holds it, it counts against the team only.</li>
                  <li><b>Departments</b>: FU1–FU3 and Day 1–3 calls count for the Confirmation team; Generate label, manifest, packed and handover count for the Dispatch team. This follows the task, not the person&apos;s role, so someone who works both teams has a score in each. A person with nothing due is not ranked.</li>
                  <li><b>Confirmation head to head</b>: <b>Confirmation %</b> = orders won (confirmed or partial paid) ÷ orders the person decided. <b>COD → Partial %</b> = COD orders that paid part up front ÷ COD orders the person decided. <b>Cancelled %</b> = cancelled ÷ orders decided (lower is better). <b>On-time %</b> = calls done on time ÷ calls due. &ldquo;Did not pick up&rdquo; is not a decision. These match the definitions on the Order funnel page.</li>
                  <li>A call due after 7 PM is due at 9 AM the next day, the same as in the queue.</li>
                  <li><b>Working hours</b> come only from actions logged in the app, never from screen or device tracking. <b>First action</b> and <b>Last action</b> are the earliest and latest piece of work that person did on a day (IST). <b>First to last</b> is the time between them: it is not hours worked, because breaks are not taken out. <b>Last login</b> is the last time the person signed in. Automatic system actions never count.</li>
                </ul>
              </details>
            </>
          )}
        </Loading>
      </div>
    </>
  );
}
