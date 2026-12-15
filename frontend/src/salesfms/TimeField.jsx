import React from "react";

// A time-of-day picker that says AM / PM out loud, so "07:00" can never be mistaken for 7 in the evening.
// value / onChange use the same "HH:MM" (24-hour) text the server stores.
const pad = (n) => String(n).padStart(2, "0");
export const clock12 = (t) => {
  if (!/^\d{2}:\d{2}$/.test(t || "")) return "—";
  const [h, m] = t.split(":").map(Number);
  return `${h % 12 || 12}:${pad(m)} ${h < 12 ? "AM" : "PM"}`;
};

export default function TimeField({ value, onChange, label, step = 5 }) {
  const [h24, m] = /^\d{2}:\d{2}$/.test(value || "") ? value.split(":").map(Number) : [9, 0];
  const pm = h24 >= 12, h12 = h24 % 12 || 12;
  const set = (h, mi, isPm) => onChange(`${pad((h % 12) + (isPm ? 12 : 0))}:${pad(mi)}`);
  const mins = [...new Set([...Array.from({ length: 60 / step }, (_, i) => i * step), m])].sort((a, b) => a - b);
  return (
    <span className="tf" role="group" aria-label={label}>
      <select className="ld-input" value={h12} onChange={(e) => set(+e.target.value, m, pm)} aria-label={label + " hour"}>
        {Array.from({ length: 12 }, (_, i) => i + 1).map((h) => <option key={h} value={h}>{h}</option>)}
      </select>
      <b>:</b>
      <select className="ld-input" value={m} onChange={(e) => set(h12, +e.target.value, pm)} aria-label={label + " minutes"}>
        {mins.map((x) => <option key={x} value={x}>{pad(x)}</option>)}
      </select>
      <span className="tf-ampm" role="radiogroup" aria-label={label + " AM or PM"}>
        <button type="button" role="radio" aria-checked={!pm} className={!pm ? "on" : ""} onClick={() => set(h12, m, false)}>AM</button>
        <button type="button" role="radio" aria-checked={pm} className={pm ? "on" : ""} onClick={() => set(h12, m, true)}>PM</button>
      </span>
    </span>
  );
}
