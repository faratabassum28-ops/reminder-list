import React from "react";

// 24-hour time picker (00–23 : 00–59). It ignores the browser / Windows locale, so it can never turn into AM / PM.
// value / onChange use the same "HH:MM" text the server stores.
const pad = (n) => String(n).padStart(2, "0");
// "09:30" -> "09:30" (kept under the old name too: pages call clock12 for the working-hours text)
export const clock24 = (t) => (/^\d{2}:\d{2}$/.test(t || "") ? t : "—");
export const clock12 = clock24;

export default function TimeField({ value, onChange, label, step = 5 }) {
  const ok = /^\d{2}:\d{2}$/.test(value || "");
  const [h, m] = ok ? value.split(":").map(Number) : [9, 0];
  const mins = [...new Set([...Array.from({ length: 60 / step }, (_, i) => i * step), m])].sort((a, b) => a - b);
  const set = (hh, mm) => onChange(`${pad(hh)}:${pad(mm)}`);
  return (
    <span className="tf" role="group" aria-label={label}>
      <select className="ld-input" value={h} onChange={(e) => set(+e.target.value, m)} aria-label={label + " hour (24-hour)"}>
        {Array.from({ length: 24 }, (_, i) => <option key={i} value={i}>{pad(i)}</option>)}
      </select>
      <b>:</b>
      <select className="ld-input" value={m} onChange={(e) => set(h, +e.target.value)} aria-label={label + " minutes"}>
        {mins.map((x) => <option key={x} value={x}>{pad(x)}</option>)}
      </select>
    </span>
  );
}
