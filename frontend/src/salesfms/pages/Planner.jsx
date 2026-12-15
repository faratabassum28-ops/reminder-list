import React, { useMemo, useState } from "react";
import PageHeader from "../../components/PageHeader.jsx";
import PageLoader from "../../components/PageLoader.jsx";
import SearchInput from "../../components/SearchInput.jsx";
import { useLeads } from "../LeadsContext.jsx";
import { Stats, TrafficLegend } from "../ui.jsx";
import WorkshopBar from "../WorkshopBar.jsx";
import { delay, dueAt, planLen, stageWho, tone, until, wa, waText, workHours } from "../leadUtils.js";
import { clock12 } from "../TimeField.jsx";

// ---------------------------------------------------------------------------
// CALL PLANNER — "what is coming, and when?"
// Every lead's NEXT follow-up, laid out as a kanban by when it falls due, so nobody is surprised by a call that
// "suddenly appears". Colours: red = overdue · yellow = due today · green = coming later / on track.
// Columns: Overdue · Today · Tomorrow · Rest of this week · Next week · Later
// ---------------------------------------------------------------------------
const IST = 330 * 60000;
const key = (d) => new Date(+new Date(d) + IST).toISOString().slice(0, 10);
const addDays = (k, n) => new Date(Date.UTC(+k.slice(0, 4), +k.slice(5, 7) - 1, +k.slice(8, 10) + n)).toISOString().slice(0, 10);
const dow = (k) => new Date(k + "T00:00:00Z").getUTCDay(); // 0 = Sunday
const clock = (d) => new Date(d).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" }).toLowerCase();
const dayName = (k, today) => (k === today ? "Today" : k === addDays(today, 1) ? "Tomorrow" : new Date(k + "T00:00:00Z").toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }));
const real = (v) => v && !/^(n\/?a|na)$/i.test(v);

const COLS = [
  ["over", "Overdue", "Call these first", "red"],
  ["today", "Today", "Due now and later today", "yellow"],
  ["tomorrow", "Tomorrow", "", "green"],
  ["week", "Rest of this week", "", "green"],
  ["next", "Next week", "", "green"],
  ["later", "Later", "", "green"],
];

const Ico = ({ d, size = 15 }) => <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>;
const PHONE = "M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92Z";
const CHAT = "M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5Z";

function PlanCard({ x, now, today, cfg, openLead, setModal }) {
  const { l, f, i, light, due, then } = x;
  const detail = [l.city, l.profession].filter(real).join(" · ");
  const prev = i > 0 ? l.fus[i - 1] : null;
  const last = prev && (prev.status || prev.note) ? `Last call: ${prev.status || "called"}${prev.note ? " · " + prev.note : ""}` : "";
  const late = light === "red" ? delay(f, now) : "";
  return (
    <article className={"pl-card tl-" + light}>
      <header>
        <button type="button" className="ld-namebtn" onClick={() => openLead(l)} title="Open this lead's details and history"><b>{l.name}</b></button>
        <span className="pl-step">{f.fixed ? "Call later" : "FU" + (i + 1)}</span>
      </header>
      <div className="pl-when">
        <i className="pl-dot" />
        <span><b>{dayName(key(due), today)} · {clock(due)}</b></span>
        <em>{light === "red" ? (late ? "overdue " + late : "due now") : until(due, now)}</em>
      </div>
      <div className="ld-small ld-clip"><a className="ld-phone" href={"tel:" + l.phone}>{l.phone}</a>{detail ? " · " + detail : ""}</div>
      {l.workshop && <div className="ld-tags"><span className="ld-ws" title="Workshop">{l.workshop}</span></div>}
      {f.fixed && f.note && <div className="ld-note">“{f.note}”</div>}
      {!f.fixed && last && <div className="ld-last ld-clip" title={last}>{last}</div>}
      {then && <div className="pl-then">Then FU{then.i + 1} · {dayName(key(then.due), today)} {clock(then.due)}</div>}
      <div className="pl-actions">
        <a className="ld-btn ld-btn-solid" href={"tel:" + l.phone}><Ico d={PHONE} /> Call</a>
        <a className="ld-btn ld-btn-wa" href={wa(l.phone, waText(l, cfg))} target="_blank" rel="noreferrer"><Ico d={CHAT} /> WhatsApp</a>
        <button type="button" className="ld-btn" onClick={() => setModal({ l, n: i + 1, set: "fus" })}>Update</button>
      </div>
    </article>
  );
}

export default function Planner() {
  const { leads, loaded, cfg, now, who, admin, setModal, inWs, openLead, callers } = useLeads();
  const [q, setQ] = useState(""), [caller, setCaller] = useState("all"), [lims, setLims] = useState({}), [only, setOnly] = useState("");
  const today = key(now), tomorrow = addDays(today, 1);
  const weekEnd = addDays(today, (7 - dow(today)) % 7), nextEnd = addDays(weekEnd, 7); // weeks run Monday → Sunday

  // each lead's NEXT open follow-up (+ the one after it, so people see what is coming behind it)
  const items = useMemo(() => {
    if (!cfg) return [];
    const out = [], n = planLen(cfg, "fus"), me = (who || "").toLowerCase();
    for (const l of leads) {
      if (l.source === "razorpay") continue; // paid-by-Razorpay leads live in their own tab
      if (me && stageWho(l, "fus") !== me) continue;
      const fus = (l.fus || []).slice(0, n), i = fus.findIndex((f) => !f.actual && !f.skipped && f.planned);
      if (i < 0) continue;
      const f = fus[i], due = dueAt(f), nx = fus.slice(i + 1).find((y) => !y.actual && !y.skipped && y.planned), light = tone(f, now), k = key(due);
      const bucket = light === "red" || k < today ? "over" : k === today ? "today" : k === tomorrow ? "tomorrow" : k <= weekEnd ? "week" : k <= nextEnd ? "next" : "later";
      out.push({ l, f, i, due, light, bucket, k, then: nx ? { i: fus.indexOf(nx), due: dueAt(nx) } : null });
    }
    return out.sort((a, b) => a.due - b.due);
  }, [leads, cfg, who, now, today, tomorrow, weekEnd, nextEnd]);

  const needle = q.trim().toLowerCase();
  const shown = items.filter((x) => inWs(x.l)
    && (!needle || [x.l.name, x.l.phone, x.l.city, x.l.profession, x.l.workshop].join(" ").toLowerCase().includes(needle))
    && (caller === "all" || (caller === "none" ? !x.l.assignedTo : (x.l.assignedTo || "").toLowerCase() === caller.toLowerCase())));
  if (!loaded || !cfg) return <PageLoader />;

  const by = (b) => shown.filter((x) => x.bucket === b);
  const counts = { red: shown.filter((x) => x.light === "red").length, yellow: shown.filter((x) => x.light === "yellow").length, green: shown.filter((x) => x.light === "green").length };
  const nextUp = shown.find((x) => x.light !== "red" && x.due >= now);
  // the next seven working days at a glance
  const days = Array.from({ length: 8 }, (_, d) => addDays(today, d)).filter((k) => !(cfg.skipSunday !== false && dow(k) === 0)).slice(0, 7);
  const perDay = (k) => shown.filter((x) => (k === today ? x.bucket === "over" || x.k === k : x.k === k)).length;
  const maxDay = Math.max(1, ...days.map(perDay));
  const showCols = only ? COLS.filter(([id]) => id === only) : COLS;
  const step = 12;

  return (
    <div className="page">
      <PageHeader title="Call Planner" subtitle={admin ? "Every lead's next call by when it is due — see what is coming today, this week and next week" : "Your calls, laid out by when they are due — so nothing arrives as a surprise"} />

      <div className={"pl-next" + (counts.red ? " has-over" : "")}>
        {counts.red > 0 && <button type="button" className="pl-next-over" onClick={() => setOnly(only === "over" ? "" : "over")}><i className="pl-dot red" /> <b>{counts.red}</b> overdue — call these first</button>}
        {nextUp
          ? <div className="pl-next-card"><span className="pl-next-label">Next call</span><b>{nextUp.l.name}</b><span>{nextUp.f.fixed ? "Call later" : "FU" + (nextUp.i + 1)} · {dayName(nextUp.k, today)} {clock(nextUp.due)}</span><em>{until(nextUp.due, now)}</em><a className="ld-btn ld-btn-solid" href={"tel:" + nextUp.l.phone}>Call</a></div>
          : !counts.red && <span className="ld-small">Nothing coming up. New leads and call-backs will appear here.</span>}
      </div>

      <Stats items={[
        ["Overdue", counts.red, counts.red ? "bad" : "", "call now"],
        ["Due today", by("today").length, by("today").length ? "accent" : "", `${by("today").filter((x) => x.due <= now).length} ready right now`],
        ["Tomorrow", by("tomorrow").length, "", dayName(tomorrow, today)],
        ["Rest of this week", by("week").length, ""],
        ["Next week", by("next").length, ""],
      ]} />

      <div className="pl-days" role="group" aria-label="Calls per day, next seven working days">
        {days.map((k) => {
          const n = perDay(k);
          return (
            <div key={k} className={"pl-day" + (k === today ? " today" : "")} title={`${dayName(k, today)}: ${n} call${n === 1 ? "" : "s"}`}>
              <b>{n}</b><span className="pl-bar"><i style={{ height: 4 + (n / maxDay) * 44 }} /></span><small>{k === today ? "Today" : new Date(k + "T00:00:00Z").toLocaleDateString("en-IN", { weekday: "short", day: "numeric", timeZone: "UTC" })}</small>
            </div>
          );
        })}
      </div>

      <WorkshopBar items={items.map((x) => x.l)} />
      <div className="toolbar ld-tbar">
        <SearchInput value={q} onChange={setQ} placeholder="Search name, phone, city, workshop… (press /)" />
        <div className="filter-row">
          {admin && (
            <select value={caller} onChange={(e) => setCaller(e.target.value)} aria-label="Caller">
              <option value="all">All callers</option><option value="none">Unassigned</option>{callers.map((c) => <option key={c}>{c}</option>)}
            </select>
          )}
          <select value={only} onChange={(e) => setOnly(e.target.value)} aria-label="Show">
            <option value="">All columns</option>{COLS.map(([id, label]) => <option key={id} value={id}>{label} only</option>)}
          </select>
          {(q || caller !== "all" || only) && <button type="button" className="ld-btn" onClick={() => { setQ(""); setCaller("all"); setOnly(""); }}>Clear filters</button>}
        </div>
      </div>
      <TrafficLegend counts={counts} />

      <div className="pl-board" data-cols={showCols.length}>
        {showCols.map(([id, label, sub, c]) => {
          const list = by(id), n = lims[id] || step;
          return (
            <section key={id} className={"pl-col pl-col-" + c} aria-label={label}>
              <header className="pl-col-head"><i className={"pl-dot " + c} /><b>{label}</b><span className="ld-col-sub">{sub}</span><span className="ld-col-count">{list.length}</span></header>
              <div className="pl-col-body">
                {list.slice(0, n).map((x) => <PlanCard key={x.l._id + ":" + x.i} x={x} now={now} today={today} cfg={cfg} openLead={openLead} setModal={setModal} />)}
                {!list.length && <div className="ld-empty ld-empty-sm">{id === "over" ? "Nothing overdue 🎉" : "Nothing here"}</div>}
              </div>
              {list.length > n && <div className="ld-more"><button type="button" className="ld-btn" onClick={() => setLims({ ...lims, [id]: n + step })}>Show {Math.min(step, list.length - n)} more ({list.length - n} left)</button></div>}
            </section>
          );
        })}
      </div>
      <p className="ld-small" style={{ marginTop: 12 }}>Each lead appears once, with its next call. Calls are due within working hours ({clock12(workHours().workStart)} – {clock12(workHours().workEnd)}); the line “Then FU…” shows what comes after.</p>
    </div>
  );
}
