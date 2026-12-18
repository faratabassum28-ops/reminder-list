import React, { useState } from "react";
import PageHeader from "../../components/PageHeader.jsx";
import PageLoader from "../../components/PageLoader.jsx";
import { useLeads } from "../LeadsContext.jsx";
import { isOver, pc, fmt, tasksOf, dueOf } from "../leadUtils.js";
import { Stats, Bar, Panel, Empty } from "../ui.jsx";
import WorkshopBar from "../WorkshopBar.jsx";

// Conversion funnel, 7-day trend, caller performance and call outcomes.
export default function Dashboard() {
  const { lqLeads: allLeads, loaded, now, admin, inWs, cfg, openLead } = useLeads();
  const [range, setRange] = useState("all");
  if (!loaded) return <PageLoader />;
  const leads = allLeads.filter(inWs);
  const L = leads.filter((l) => range === "all" || (range === "today" ? new Date(l.ts).toDateString() === now.toDateString() : now - new Date(l.ts) < 7 * 864e5));
  const all = L.flatMap((l) => l.fus.map((f, i) => ({ f, i, l })));
  const done = all.filter((x) => x.f.actual).length;
  const over = all.filter((x) => isOver(x.f, now)).length;
  const contacted = L.filter((l) => l.fus.some((f) => f.actual)).length;
  const conn = L.filter((l) => l.fus.some((f) => f.status === "Connected")).length;
  const d1 = L.filter((l) => l.day1).length, d2 = L.filter((l) => l.day2).length;
  const fun = [["Leads", L.length], ["Contacted", contacted], ["Connected", conn], ["Day 1 attended", d1], ["Day 2 attended", d2]];
  const trend = [6, 5, 4, 3, 2, 1, 0].map((n) => {
    const d = new Date(now); d.setDate(d.getDate() - n);
    return { d: d.toLocaleDateString("en-IN", { weekday: "short" }), c: leads.filter((l) => new Date(l.ts).toDateString() === d.toDateString()).length };
  });
  const tmax = Math.max(1, ...trend.map((t) => t.c));
  const by = {};
  L.forEach((l) => {
    const w = (by[l.assignedTo || "Unassigned"] ||= { n: 0, done: 0, over: 0, conn: 0 });
    w.n++;
    if (l.fus.some((f) => f.status === "Connected")) w.conn++;
    l.fus.forEach((f) => { if (f.actual) w.done++; else if (isOver(f, now)) w.over++; });
  });
  const W = {};
  allLeads.forEach((l) => {
    const w = (W[l.workshop || "No workshop"] ||= { k: l.workshop || "No workshop", n: 0, c: 0, conn: 0, d1: 0, d2: 0 });
    w.n++; if (l.fus.some((f) => f.actual)) w.c++; if (l.fus.some((f) => f.status === "Connected")) w.conn++; if (l.day1) w.d1++; if (l.day2) w.d2++;
  });
  const wsRows = Object.values(W).filter((w) => w.k !== "No workshop" || Object.keys(W).length > 1).sort((a, b) => b.n - a.n);
  // DNP leads: the latest call was DNP and no outcome yet -> FU2 / FU3 are the retries; show who is waiting for which call
  const stop = new Set(["Connected", ...(cfg?.closeStatuses || [])]);
  const dnp = L.map((l) => {
    const calls = l.fus.filter((f) => f.actual).sort((a, b) => new Date(a.actual) - new Date(b.actual));
    if (!calls.length || calls[calls.length - 1].status !== "DNP" || calls.some((f) => stop.has(f.status))) return null;
    const next = tasksOf([l], "", cfg).find((t) => t.set === "fus");
    return { l, tries: calls.filter((f) => f.status === "DNP").length, next };
  }).filter(Boolean).sort((a, b) => (a.next ? +dueOf(a.next.f) : Infinity) - (b.next ? +dueOf(b.next.f) : Infinity));
  const dnpLost = dnp.filter((x) => !x.next).length;
  const st = {};
  all.filter((x) => x.f.status).forEach((x) => (st[x.f.status] = (st[x.f.status] || 0) + 1));
  return (
    <div className="page">
      <PageHeader title="Dashboard" subtitle={admin ? "Funnel, caller performance and call outcomes across all leads" : "Your funnel and call outcomes"}
        meta={<select className="ld-select" value={range} onChange={(e) => setRange(e.target.value)} aria-label="Date range"><option value="all">All time</option><option value="today">Today's leads</option><option value="7d">Last 7 days</option></select>} />
      <WorkshopBar items={allLeads} />
      <Stats items={[["Leads", L.length, "accent"], ["Connect rate", pc(conn, L.length), "good"], ["Follow-ups done", done], ["DNP to call again", dnp.length - dnpLost, dnp.length - dnpLost ? "accent" : ""], ...(admin ? [["Overdue", over, over ? "bad" : ""]] : []), ["Day 1 → Day 2", `${d1} → ${d2}`]]} />
      <div className="ld-grid2">
        <Panel title="Conversion funnel">{fun.map(([k, v]) => <Bar key={k} label={k} v={v} max={fun[0][1]} extra={fun[0][1] ? ` (${Math.round((v / fun[0][1]) * 100)}%)` : ""} />)}</Panel>
        <Panel title="New leads – last 7 days">
          <div className="ld-trend">{trend.map((t) => <div key={t.d}><b>{t.c}</b><span className="ld-mb"><i style={{ height: 10 + (t.c / tmax) * 90 }} /></span><small>{t.d}</small></div>)}</div>
        </Panel>
        <Panel title={admin ? "Caller performance" : "My performance"}>
          <div className="table-wrap ld-flush"><table className="table">
            <thead><tr><th>Caller</th><th>Leads</th><th>Done</th>{admin && <th>Overdue</th>}<th>Connected</th></tr></thead>
            <tbody>{Object.entries(by).map(([k, v]) => <tr key={k}><td><b>{k}</b></td><td>{v.n}</td><td>{v.done}</td>{admin && <td className={v.over ? "ld-bad" : ""}>{v.over}</td>}<td>{v.conn}</td></tr>)}</tbody>
          </table></div>
        </Panel>
        <Panel title="Workshop analysis">
          <div className="table-wrap ld-flush"><table className="table">
            <thead><tr><th>Workshop</th><th>Leads</th><th>Contacted</th><th>Connected</th><th>Connect %</th><th>Day 1</th><th>Day 2</th></tr></thead>
            <tbody>{wsRows.map((w) => <tr key={w.k}><td><b>{w.k}</b></td><td>{w.n}</td><td>{w.c}</td><td>{w.conn}</td><td>{pc(w.conn, w.n)}</td><td>{w.d1}</td><td>{w.d2}</td></tr>)}</tbody>
          </table></div>
          {!wsRows.length && <Empty>No workshop names yet — type them in the sheet's Workshop Name column.</Empty>}
        </Panel>
        <Panel title={`DNP — call again (${dnp.length})`} className="ld-span2">
          {dnp.length ? (
            <div className="table-wrap ld-flush"><table className="table">
              <thead><tr><th>Lead</th><th>Caller</th><th>DNP so far</th><th>Next call</th><th>Due</th></tr></thead>
              <tbody>{dnp.slice(0, 50).map(({ l, tries, next }) => (
                <tr key={l._id}>
                  <td><button type="button" className="ld-namebtn" onClick={() => openLead(l)}><b>{l.name}</b></button></td>
                  <td>{l.assignedTo || "Unassigned"}</td><td>{tries}</td>
                  <td>{next ? "FU" + (next.i + 1) : <span className="ld-bad">none left</span>}</td>
                  <td className={next && isOver(next.f, now) ? "ld-bad" : ""}>{next ? fmt(dueOf(next.f)) : "—"}</td>
                </tr>
              ))}</tbody>
            </table></div>
          ) : <Empty>No DNP leads waiting for a call</Empty>}
          {dnp.length > 50 && <p className="ld-small">Showing the first 50 of {dnp.length}.</p>}
          {dnpLost > 0 && admin && <p className="ld-small ld-bad">{dnpLost} DNP lead{dnpLost > 1 ? "s have" : " has"} no call left — Settings → "Bring back DNP follow-ups" opens them again.</p>}
        </Panel>
        <Panel title="Call outcomes">
          {Object.entries(st).sort((a, b) => b[1] - a[1]).map(([k, v]) => <Bar key={k} label={k} v={v} max={done} tone="good" />)}
          {!done && <Empty>No calls logged yet</Empty>}
        </Panel>
      </div>
    </div>
  );
}
