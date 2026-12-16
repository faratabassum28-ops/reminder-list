import React from "react";

// 24-hour time picker (00–23 : 00–59). Unlike <input type="time"> it ignores the browser / Windows locale,
// so it can never turn into AM / PM or hide it in a narrow box. value / onChange use "HH:MM" text, same as the server stores.
const pad = (n) => String(n).padStart(2, "0");
export default function TimeField24({ value, onChange, label = "Time", step = 5, className = "ld-input" }) {
  const ok = /^\d{2}:\d{2}$/.test(value || "");
  const [h, m] = ok ? value.split(":").map(Number) : [null, null];
  const mins = [...new Set([...Array.from({ length: 60 / step }, (_, i) => i * step), ...(m == null ? [] : [m])])].sort((a, b) => a - b);
  const set = (hh, mm) => onChange(`${pad(hh)}:${pad(mm)}`);
  return (
    <span role="group" aria-label={label} style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
      <select className={className} style={{ width: "auto" }} value={h ?? ""} onChange={(e) => set(+e.target.value, m ?? 0)} aria-label={label + " hour (24-hour)"}>
        {h == null && <option value="">--</option>}
        {Array.from({ length: 24 }, (_, i) => <option key={i} value={i}>{pad(i)}</option>)}
      </select>
      <b>:</b>
      <select className={className} style={{ width: "auto" }} value={m ?? ""} onChange={(e) => set(h ?? 0, +e.target.value)} aria-label={label + " minutes"}>
        {m == null && <option value="">--</option>}
        {mins.map((x) => <option key={x} value={x}>{pad(x)}</option>)}
      </select>
    </span>
  );
}
