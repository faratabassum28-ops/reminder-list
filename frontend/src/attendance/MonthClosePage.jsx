import React, { useCallback, useEffect, useState } from "react";
import { api, downloadFile } from "../api.js";
import PageHeader from "../components/PageHeader.jsx";
import { useToast } from "../components/Toast.jsx";
import { useAtt, MonthNav, monthShort } from "./ui.jsx";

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

  return (
    <>
      <PageHeader title="Month Close" subtitle="Check the month, lock it, then download the salary sheet." meta={d && (d.locked ? <span className="at-lock">🔒 Locked{d.lock?.by ? ` by ${d.lock.by}` : ""}</span> : <span className="at-lock open">Open</span>)} />
      <div className="at-bar">
        <MonthNav month={month} onChange={setMonth} max={me.month} />
        <span className="grow" />
        {d && <button type="button" className={d.locked ? "btn-ghost" : ""} disabled={busy || (!d.locked && !d.canLock)} onClick={toggleLock}>{d.locked ? "Unlock month" : "Lock month"}</button>}
        <button type="button" disabled={busy || !d} onClick={download}>Download Salary Sheet</button>
      </div>
      {error && <div className="modal-alert">{error}</div>}
      {d && !d.locked && <p className="at-note">Lock the month on the 1st, once the Coordinator has finished. A locked month can't be changed by anyone until you unlock it.</p>}
      {d && d.unmarked > 0 && <div className="at-warn">{d.unmarked} working day{d.unmarked === 1 ? " is" : "s are"} still not marked in this month. Unmarked days are paid as normal days, so mark or fix them first.</div>}
      {d && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr><th>Name</th><th>Department</th><th className="at-num" title="Full days marked Present">Present</th><th className="at-num">Half</th><th className="at-num">Short</th><th className="at-num">Extra Hol.</th><th className="at-num">Casual</th><th className="at-num">Emerg.</th><th className="at-num">Absent</th><th className="at-num" title="Weekly offs worked (comp days)">WW</th><th className="at-num">Not employed</th><th className="at-num" title="Leave days, before the free allowance">Leave days</th><th className="at-num">Deductible</th><th className="at-num">Payable</th><th className="at-num">Unmarked</th></tr>
            </thead>
            <tbody>
              {d.rows.map((r) => (
                <tr key={r.profileId}>
                  <td><b>{r.name}</b>{!r.allowance && <span className="at-note"> · no allowance</span>}</td><td>{r.department || "—"}</td>
                  <td className="at-num">{n(r.present)}</td><td className="at-num">{n(r.half)}</td><td className="at-num">{n(r.short)}</td><td className="at-num">{n(r.extra)}</td><td className="at-num">{n(r.casual)}</td><td className="at-num">{n(r.emergency)}</td><td className="at-num">{n(r.absent)}</td><td className="at-num">{n(r.worked)}</td><td className="at-num">{n(r.notEmployed)}</td>
                  <td className="at-num">{n(r.leaveDays)}</td><td className="at-num"><b>{n(r.deductible)}</b></td><td className="at-num"><b>{n(r.payable)}</b> / {r.daysInMonth}</td><td className="at-num">{r.unmarked || ""}</td>
                </tr>
              ))}
              {!d.rows.length && <tr><td colSpan={15}>No one was employed in this month.</td></tr>}
            </tbody>
          </table>
        </div>
      )}
      <p className="at-note">The downloaded file has the yellow "Monthly Salary (₹)" column to fill in; Per Day, Final Salary and the month's total then calculate themselves. Only the yellow column can be typed in.</p>
    </>
  );
}
