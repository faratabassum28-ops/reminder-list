import React, { useCallback, useEffect, useState } from "react";
import { api, downloadFile } from "../api.js";
import PageHeader from "../components/PageHeader.jsx";
import { useToast } from "../components/Toast.jsx";
import { useAtt, MonthNav, Modal, monthShort } from "./ui.jsx";

export default function MonthClosePage() {
  const { me } = useAtt();
  const toast = useToast();
  const [month, setMonth] = useState(me.month);
  const [d, setD] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const load = useCallback(() => api.att(`/month?month=${month}`).then((r) => { setD(r); setError(""); }).catch((e) => setError(e.message)), [month]);
  useEffect(() => { setD(null); load(); }, [load]);

  const toggleLock = async () => {
    const lock = !d.locked;
    if (lock && d.unmarked > 0 && !window.confirm(`${d.unmarked} working day${d.unmarked === 1 ? " is" : "s are"} still not marked. Lock anyway?`)) return;
    if (!lock && !window.confirm("Unlock this month? The Coordinator will be able to edit it again.")) return;
    setBusy(true);
    try { await api.att(`/month/${lock ? "lock" : "unlock"}`, { method: "POST", body: JSON.stringify({ month }) }); toast(lock ? "Month locked" : "Month unlocked", "good"); await load(); } catch (e) { toast(e.message, "bad"); } finally { setBusy(false); }
  };
  const download = async () => {
    setBusy(true);
    try { await downloadFile(`/attendance/month/export?month=${month}`, `Salary_${monthShort(month)}_${month.slice(0, 4)}.xlsx`); } catch (e) { toast(e.message, "bad"); } finally { setBusy(false); }
  };
  const n = (x) => (Number.isInteger(x) ? x : x.toFixed(1));
  const money = (x) => (x === null || x === undefined ? "" : x.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
  const [importing, setImporting] = useState(false);
  // One person's salary was saved: update that row and the month's total without reloading.
  const saved = (profileId, res) => setD((x) => {
    const rows = x.rows.map((r) => (r.profileId === profileId ? { ...r, salary: res.salary, perDay: res.perDay, final: res.final } : r));
    return { ...x, rows, totalSalary: Math.round(rows.reduce((t, r) => t + (r.final || 0), 0) * 100) / 100 };
  });
  const copyLast = async () => {
    setBusy(true);
    try { const r = await api.att("/month/salary/copy", { method: "POST", body: JSON.stringify({ month }) }); toast(r.copied ? `${r.copied} salaries copied from last month` : "Nothing to copy: everyone already has a salary, or last month had none", r.copied ? "good" : "default"); await load(); } catch (e) { toast(e.message, "bad"); } finally { setBusy(false); }
  };

  return (
    <>
      <PageHeader title="Month Close" subtitle="Check the month, lock it, then download the salary sheet." meta={d && (d.locked ? <span className="at-lock">🔒 Locked{d.lock?.by ? ` by ${d.lock.by}` : ""}</span> : <span className="at-lock open">Open</span>)} />
      <div className="at-bar">
        <MonthNav month={month} onChange={setMonth} max={me.month} />
        <span className="grow" />
        <button type="button" className="btn-ghost" disabled={busy} onClick={() => setImporting(true)}>Import old attendance</button>
        <button type="button" className="btn-ghost" disabled={busy || !d} onClick={copyLast}>Copy last month's salaries</button>
        {d && <button type="button" className={d.locked ? "btn-ghost" : ""} disabled={busy || (!d.locked && !d.canLock)} onClick={toggleLock}>{d.locked ? "Unlock month" : "Lock month"}</button>}
        <button type="button" disabled={busy || !d} onClick={download}>Download Salary Sheet</button>
      </div>
      {error && <div className="modal-alert">{error}</div>}
      <p className="at-note"><b>No salary deduction:</b> 1 Paid Leave and 2 Short Leaves a month (full-time team members), and any Comp-Off. Type each person's monthly salary in the Salary column; Per Day and Final Salary work themselves out.</p>
      {d && !d.locked && <p className="at-note">Lock the month on the 1st, once the Coordinator has finished. A locked month can't be changed by anyone until you unlock it.</p>}
      {d && d.unmarked > 0 && <div className="at-warn">{d.unmarked} working day{d.unmarked === 1 ? " is" : "s are"} still not marked in this month. Unmarked days are paid as normal days, so mark or fix them first.</div>}
      {d && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr><th>Name</th><th>Department</th><th className="at-num" title="Full days marked Present">Present</th><th className="at-num">Half</th><th className="at-num">Short</th><th className="at-num">Extra Hol.</th><th className="at-num">Casual</th><th className="at-num">Emerg.</th><th className="at-num">Absent</th><th className="at-num" title="Comp-Offs taken (never deducted)">Comp-Off</th><th className="at-num" title="Weekly offs worked (comp days)">WW</th><th className="at-num">Not employed</th><th className="at-num" title="Leave days, before the free allowance">Leave days</th><th className="at-num">Deductible</th><th className="at-num">Payable</th><th className="at-num">Unmarked</th><th className="at-num at-salcol">Monthly Salary (₹)</th><th className="at-num">Per day</th><th className="at-num">Final Salary</th></tr>
            </thead>
            <tbody>
              {d.rows.map((r) => (
                <tr key={r.profileId}>
                  <td><b>{r.name}</b>{!r.allowance && <span className="at-note"> · no allowance</span>}</td><td>{r.department || "—"}</td>
                  <td className="at-num">{n(r.present)}</td><td className="at-num">{n(r.half)}</td><td className="at-num">{n(r.short)}</td><td className="at-num">{n(r.extra)}</td><td className="at-num">{n(r.casual)}</td><td className="at-num">{n(r.emergency)}</td><td className="at-num">{n(r.absent)}</td><td className="at-num">{n(r.compOff)}</td><td className="at-num">{n(r.worked)}</td><td className="at-num">{n(r.notEmployed)}</td>
                  <td className="at-num">{n(r.leaveDays)}</td><td className="at-num"><b>{n(r.deductible)}</b></td><td className="at-num"><b>{n(r.payable)}</b> / {r.daysInMonth}</td><td className="at-num">{r.unmarked || ""}</td>
                  <td className="at-num"><SalaryInput row={r} month={month} onSaved={saved} /></td>
                  <td className="at-num">{money(r.perDay)}</td><td className="at-num"><b>{money(r.final)}</b></td>
                </tr>
              ))}
              {!d.rows.length && <tr><td colSpan={19}>No one was employed in this month.</td></tr>}
              {d.rows.length > 0 && <tr className="at-total"><td colSpan={18} style={{ textAlign: "right" }}><b>Total salary for the month</b></td><td className="at-num"><b>{money(d.totalSalary)}</b></td></tr>}
            </tbody>
          </table>
        </div>
      )}
      <p className="at-note">The downloaded file comes with the salaries typed here already filled into its yellow "Monthly Salary (₹)" column; Per Day, Final Salary and the month's total calculate themselves there too.</p>
      {importing && <ImportOldModal defaultMonth={month} onClose={() => setImporting(false)} onDone={() => { setImporting(false); load(); }} />}
    </>
  );
}

// A salary box: saves when you leave it or press Enter. Works on a locked month too.
function SalaryInput({ row, month, onSaved }) {
  const toast = useToast();
  const [v, setV] = useState(row.salary === null || row.salary === undefined ? "" : String(row.salary));
  const [busy, setBusy] = useState(false);
  useEffect(() => { setV(row.salary === null || row.salary === undefined ? "" : String(row.salary)); }, [row.salary, row.profileId, month]);
  const save = async () => {
    const cur = row.salary === null || row.salary === undefined ? "" : String(row.salary);
    if (v.trim() === cur) return;
    setBusy(true);
    try { onSaved(row.profileId, await api.att("/month/salary", { method: "PUT", body: JSON.stringify({ month, profileId: row.profileId, salary: v.trim() }) })); }
    catch (e) { toast(e.message, "bad"); setV(cur); } finally { setBusy(false); }
  };
  return <input className="at-salary" type="number" min="0" step="any" inputMode="decimal" placeholder="Type salary" value={v} disabled={busy} onChange={(e) => setV(e.target.value)} onBlur={save} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} aria-label={`Monthly salary for ${row.name}`} />;
}

// Bring in earlier attendance from the Google Sheet: paste the sheet's grid (pick its month) or rows of Name, Date, Status.
function ImportOldModal({ defaultMonth, onClose, onDone }) {
  const toast = useToast();
  const [text, setText] = useState("");
  const [month, setMonth] = useState(defaultMonth);
  const [replace, setReplace] = useState(false);
  const [prev, setPrev] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const run = async (dryRun) => {
    setBusy(true); setErr("");
    try {
      const r = await api.att("/import/attendance", { method: "POST", body: JSON.stringify({ text, month, replace, dryRun }) });
      if (dryRun) setPrev(r); else { toast(`${r.written} days imported`, "good"); onDone(); }
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  return (
    <Modal title="Import old attendance" sub="Copy from Google Sheets. You can paste the whole Attendance tab with all its month blocks at once (each block is read by its May 2026 style title), or rows of Name, Date, Status. Codes: P or F, H, SL, SL-M, SL-E, PL or EH, CL or LC, EL or LE, A or AU, CO, WW. WO, holidays and blanks are skipped." onClose={onClose} wide>
      <div className="at-bar">
        <label className="at-check">Month (only if the paste has no month titles) <input type="month" value={month} onChange={(e) => { setMonth(e.target.value); setPrev(null); }} /></label>
        <label className="at-check"><input type="checkbox" checked={replace} onChange={(e) => { setReplace(e.target.checked); setPrev(null); }} /> Replace days that are already marked</label>
      </div>
      <textarea className="at-paste" value={text} onChange={(e) => { setText(e.target.value); setPrev(null); }} placeholder={"Name\t1\t2\t3\t4 ...\nRahul Bidlan\tP\tP\tCL\tP ..."} />
      {err && <p className="modal-alert">{err}</p>}
      {prev && (
        <div className="at-note">
          <p><b>{prev.willWrite}</b> days for <b>{prev.people}</b> people will be imported ({prev.format}{prev.months.length ? `, ${prev.months.join(", ")}` : ""}).</p>
          {prev.skippedExisting > 0 && <p>{prev.skippedExisting} days already marked (kept). Tick "Replace" to overwrite them.</p>}
          {prev.skippedLinked > 0 && <p>{prev.skippedLinked} days come from a leave request (kept).</p>}
          {prev.skippedNotEmployed > 0 && <p>{prev.skippedNotEmployed} days before joining or after exit (skipped).</p>}
          {prev.skippedFuture > 0 && <p>{prev.skippedFuture} future days (skipped).</p>}
          {prev.unmatchedCount > 0 && <p className="at-warn">{prev.unmatchedCount} names are not on the team, so they are skipped: {prev.unmatched.join(", ")}{prev.unmatchedCount > prev.unmatched.length ? "…" : ""}. Add them under Team Members first, then import again.</p>}
          {prev.unknown.length > 0 && <p className="at-warn">Codes not understood (skipped): {prev.unknown.map((u) => `${u.value} ×${u.count}`).join(", ")}</p>}
          {prev.badDates.length > 0 && <p className="at-warn">Dates not understood, for example: {prev.badDates.join(", ")}. Use 2026-11-16 or 16/11/2026.</p>}
          {prev.lockedMonths.length > 0 && <p className="at-warn">{prev.lockedMonths.join(", ")} {prev.lockedMonths.length === 1 ? "is" : "are"} locked. Unlock first.</p>}
        </div>
      )}
      <div className="modal-actions">
        <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
        <button type="button" className="btn-ghost" disabled={busy || !text.trim()} onClick={() => run(true)}>Preview</button>
        <button type="button" disabled={busy || !prev || !prev.willWrite || prev.lockedMonths.length > 0} onClick={() => run(false)}>{busy ? "Working…" : `Import ${prev?.willWrite || ""} days`.replace("  ", " ")}</button>
      </div>
    </Modal>
  );
}
