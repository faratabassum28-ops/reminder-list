import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api.js";
import PageHeader from "../components/PageHeader.jsx";
import { useToast } from "../components/Toast.jsx";
import { useAtt, CODES, LEGEND, MonthNav, DOW, cellText, cellTitle, dayLabel, shortDate } from "./ui.jsx";

// What the Coordinator can put on a day. Weekly offs and holidays can only be "worked" (WW).
const WORKDAY = [
  ["F", "Present", "F", "full"], ["H", "Half Day", "H", "full"], ["SL", "Short Leave", "SL", "full"],
  ["LC", "Casual Leave (full day)", "LC", "full"], ["LC", "Casual Leave, first half", "LC", "first"], ["LC", "Casual Leave, second half", "LC", "second"],
  ["LE", "Emergency Leave (full day)", "LE", "full"], ["LE", "Emergency Leave, first half", "LE", "first"], ["LE", "Emergency Leave, second half", "LE", "second"],
  ["AU", "Absent (unapproved)", "AU", "full"],
];
const OFFDAY = [["WW", "Worked on this day (WW)", "WW", "full"]];

export default function GridPage() {
  const { me, reloadCount } = useAtt();
  const toast = useToast();
  const [month, setMonth] = useState(me.month);
  const [dept, setDept] = useState("");
  const [q, setQ] = useState("");
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [pop, setPop] = useState(null); // { row, date, cell, x, y }
  const [busy, setBusy] = useState(false);
  const popRef = useRef(null);

  const load = useCallback(() => {
    return api.att(`/grid?month=${month}${dept ? `&department=${encodeURIComponent(dept)}` : ""}`).then((d) => { setData(d); setError(""); }).catch((e) => setError(e.message));
  }, [month, dept]);
  useEffect(() => { setData(null); load(); }, [load]);

  useEffect(() => {
    if (!pop) return undefined;
    const close = (e) => { if (!popRef.current?.contains(e.target)) setPop(null); };
    const key = (e) => e.key === "Escape" && setPop(null);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", key);
    window.addEventListener("scroll", () => setPop(null), true);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", key); };
  }, [pop]);

  const rows = useMemo(() => (data?.rows || []).filter((r) => !q.trim() || r.name.toLowerCase().includes(q.trim().toLowerCase())), [data, q]);
  const today = data?.today;
  const editableDate = (date) => data?.editable && date <= today;

  const openCell = (e, row, date) => {
    const cell = row.cells[date];
    if (!cell || cell.c === "NA") return;
    if (!data.editable) return toast(data.locked ? `${month} is locked. Only Admin can unlock it.` : "Only the current and previous month can be edited", "bad");
    if (date > today) return toast("You can only mark today or earlier days", "bad");
    if (cell.l) return toast("This day comes from a Leave Request. Cancel the request on the Approvals page to change it.", "bad");
    const r = e.currentTarget.getBoundingClientRect();
    setPop({ row, date, cell, x: Math.min(r.left, window.innerWidth - 240), y: Math.min(r.bottom + 4, window.innerHeight - 420) });
  };

  const setCell = async (status, part = "full") => {
    const { row, date } = pop;
    setPop(null);
    try {
      const res = await api.att("/grid/cell", { method: "PUT", body: JSON.stringify({ profileId: row.profileId, date, status, part }) });
      setData((d) => ({ ...d, rows: d.rows.map((x) => (x.profileId === row.profileId ? { ...x, cells: { ...x.cells, [date]: res.cell }, totals: res.totals } : x)) }));
    } catch (e) { toast(e.message, "bad"); load(); }
  };

  const markAll = async () => {
    const date = month === me.month ? today : null;
    if (!date) return toast("Switch to the current month to mark today", "bad");
    if (!window.confirm(`Mark everyone Present for ${dayLabel(date)} who has nothing marked yet?\nLeave, weekly offs and holidays are left alone.`)) return;
    setBusy(true);
    try {
      const r = await api.att("/grid/mark-all", { method: "POST", body: JSON.stringify({ date, department: dept }) });
      toast(r.marked ? `${r.marked} marked Present` : "Nobody left to mark", r.marked ? "good" : "default");
      await load();
      reloadCount();
    } catch (e) { toast(e.message, "bad"); } finally { setBusy(false); }
  };

  return (
    <>
      <PageHeader title="Attendance Grid" subtitle="One row per person, one column per day. Click a day to mark it." meta={data && (data.locked ? <span className="at-lock">🔒 Locked{data.lock?.by ? ` by ${data.lock.by}` : ""}</span> : <span className="at-lock open">Open</span>)} />
      <div className="at-bar">
        <MonthNav month={month} onChange={setMonth} max={me.month} />
        <select value={dept} onChange={(e) => setDept(e.target.value)} aria-label="Department">
          <option value="">All departments</option>
          {(data?.departments || me.settings.departments).map((d) => <option key={d} value={d}>{d}</option>)}
        </select>
        <input type="search" placeholder="Find a person" value={q} onChange={(e) => setQ(e.target.value)} />
        <span className="grow" />
        <button type="button" onClick={markAll} disabled={busy || !data?.editable || month !== me.month}>Mark all Present (today)</button>
      </div>
      {error && <div className="modal-alert">{error}</div>}
      {!data && !error && <p className="at-note">Loading the grid…</p>}
      {data && (
        <>
          <div className="at-grid-wrap">
            <table className="at-grid">
              <thead>
                <tr>
                  <th className="nm">Name</th>
                  {data.days.map((d) => (
                    <th key={d.date} className={(d.date === today ? "today " : "") + (d.holidays.length ? "hol" : "")} title={d.holidays.map((h) => h.name + (h.type === "half" ? " (half day)" : "") + (h.appliesTo.length ? ` — ${h.appliesTo.join(", ")}` : "")).join("\n") || dayLabel(d.date)}>
                      <b>{Number(d.date.slice(8))}</b>{DOW[d.dow].slice(0, 2)}
                    </th>
                  ))}
                  <th className="tot" title="Full days present (free Short Leaves count as present)">F</th>
                  <th className="tot" title="Half days (Short Leaves beyond the free ones count here)">H</th>
                  <th className="tot" title="Leave days (halves count 0.5)">L</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.profileId}>
                    <td className="nm">{r.name}<small>{r.department || "—"}{r.employmentType !== "Full-time" ? ` · ${r.employmentType}` : ""}</small></td>
                    {data.days.map((d) => {
                      const c = r.cells[d.date] || { c: "" };
                      const cls = (CODES[c.c]?.cls || "blank") + (c.c === "" && d.date <= today ? " past" : "") + (c.l ? " linked" : "");
                      return (
                        <td key={d.date} className="cell">
                          <button type="button" className={"at-cell " + cls} title={cellTitle(c) + (c.by ? `\nMarked by ${c.by}` : "")} disabled={c.c === "NA" || !editableDate(d.date)} onClick={(e) => openCell(e, r, d.date)}>{cellText(c)}</button>
                        </td>
                      );
                    })}
                    <td className="tot">{r.totals.F}</td>
                    <td className="tot">{r.totals.H}</td>
                    <td className="tot">{r.totals.L}</td>
                  </tr>
                ))}
                {!rows.length && <tr><td className="nm" colSpan={data.days.length + 4}>No one to show. Add people under Team Members.</td></tr>}
              </tbody>
            </table>
          </div>
          <div className="at-legend">{LEGEND.map((c) => <span key={c}><i className={"at-chip " + CODES[c].cls}>{c}</i>{CODES[c].label}</span>)}<span>Striped = past day not marked yet · LC½ / LE½ = half day</span></div>
          {!data.editable && <p className="at-note">{data.locked ? "This month is locked: nothing can change until Admin unlocks it." : "This month can no longer be edited."}</p>}
        </>
      )}

      {pop && (
        <div className="at-pop" ref={popRef} style={{ left: pop.x, top: pop.y }}>
          <h4>{pop.row.name}</h4>
          <p>{dayLabel(pop.date)}{pop.cell.by ? ` · last marked by ${pop.cell.by}` : ""}</p>
          {(pop.cell.c === "WO" || pop.cell.c === "CH" || pop.cell.c === "WW" ? OFFDAY : WORKDAY).map(([status, label, , part]) => (
            <button key={status + part} type="button" onClick={() => setCell(status, part)}>
              <i className={"at-chip " + CODES[status].cls}>{status}{part !== "full" ? "½" : ""}</i>{label}
            </button>
          ))}
          {pop.cell.c !== "" && !["WO", "CH", "HH"].includes(pop.cell.c) && <button type="button" className="clr" onClick={() => setCell("")}>{pop.cell.c === "WW" ? "Clear (back to weekly off / holiday)" : "Clear this day"}</button>}
        </div>
      )}
    </>
  );
}
