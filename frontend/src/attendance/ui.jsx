import React, { createContext, useContext, useEffect } from "react";

// What every Attendance screen needs to know about the signed-in person (loaded once by AttendanceApp from /attendance/me).
export const AttContext = createContext(null);
export const useAtt = () => useContext(AttContext);

// ---- status codes: the one place that says what each code is called and how it is coloured ----
export const CODES = {
  F: { label: "Present", cls: "f" },
  H: { label: "Half Day", cls: "h" },
  SL: { label: "Short Leave", cls: "sl" },
  EH: { label: "Paid Leave", cls: "eh" },
  LC: { label: "Casual Leave", cls: "lc" },
  LE: { label: "Emergency Leave", cls: "le" },
  AU: { label: "Absent (unapproved)", cls: "au" },
  CO: { label: "Comp-Off (no deduction)", cls: "co" },
  WW: { label: "Worked on weekly off", cls: "ww" },
  WO: { label: "Weekly Off", cls: "wo" },
  CH: { label: "Company Holiday", cls: "ch" },
  HH: { label: "Half-day Holiday", cls: "hh" },
  NA: { label: "Not employed", cls: "na" },
  "": { label: "Not marked", cls: "blank" },
};
export const LEGEND = ["F", "H", "SL", "EH", "LC", "LE", "AU", "CO", "WW", "WO", "CH"];
export const LEAVE_LABEL = { EH: "Paid Leave", SL: "Short Leave", LC: "Casual Leave", LE: "Emergency Leave" };

// Text shown inside a cell: LC / LE halves get a ½.
export const cellText = (c) => {
  if (!c || c.c === "") return "";
  if (c.c === "NA") return "–";
  if ((c.c === "LC" || c.c === "LE") && c.p) return `${c.c}½`;
  if (c.c === "SL" && c.p) return c.p === "first" ? "SL-M" : "SL-E"; // Short Leave: Morning / Evening
  return c.c;
};
export const cellTitle = (c) => {
  const base = CODES[c?.c ?? ""]?.label || "";
  const part = c?.c === "SL" ? (c?.p === "first" ? " (morning)" : c?.p === "second" ? " (evening)" : "") : c?.p === "first" ? " (first half)" : c?.p === "second" ? " (second half)" : "";
  const time = c?.f ? ` ${c.f}–${c.t}` : "";
  const name = c?.n ? ` · ${c.n}` : "";
  return base + part + time + name;
};

// ---- dates (all "YYYY-MM-DD" / "YYYY-MM" strings, same as the server) ----
const pad = (n) => String(n).padStart(2, "0");
export const addMonths = (ym, n) => {
  const t = Number(ym.slice(0, 4)) * 12 + (Number(ym.slice(5, 7)) - 1) + n;
  return `${Math.floor(t / 12)}-${pad((t % 12) + 1)}`;
};
export const monthLabel = (ym) => new Date(`${ym}-01T00:00:00Z`).toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });
export const monthShort = (ym) => new Date(`${ym}-01T00:00:00Z`).toLocaleDateString("en-US", { month: "short", timeZone: "UTC" });
export const dayLabel = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
export const shortDate = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
export const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

// ---- small shared pieces ----
export function MonthNav({ month, onChange, max, min }) {
  return (
    <div className="at-monthnav">
      <button type="button" className="btn-ghost" onClick={() => onChange(addMonths(month, -1))} disabled={min && month <= min} aria-label="Previous month">‹</button>
      <strong>{monthLabel(month)}</strong>
      <button type="button" className="btn-ghost" onClick={() => onChange(addMonths(month, 1))} disabled={max && month >= max} aria-label="Next month">›</button>
    </div>
  );
}

export function Modal({ title, sub, onClose, children, wide }) {
  useEffect(() => {
    const onKey = (e) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="modal-scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" style={wide ? { width: "min(720px, 100%)" } : undefined} role="dialog" aria-label={title}>
        <div className="modal-head">
          <div><h3>{title}</h3>{sub && <p className="modal-sub">{sub}</p>}</div>
          <button type="button" className="modal-x" onClick={onClose} aria-label="Close">×</button>
        </div>
        {children}
      </div>
    </div>
  );
}

export const StatusBadge = ({ status }) => (
  <span className={"badge " + (status === "Approved" ? "badge-good" : status === "Pending" ? "badge-neutral" : "badge-bad")}>{status}</span>
);

export function Empty({ children }) {
  return <div className="empty-state">{children}</div>;
}
