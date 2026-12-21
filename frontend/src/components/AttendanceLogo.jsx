import React, { useId } from "react";

// Attendance mark — a calendar page with a tick on today's date. Olive-green tile, matching the Attendance accent colour inside the app. Pure SVG.
export default function AttendanceLogo({ size = 34, className = "" }) {
  const uid = useId().replace(/:/g, "");
  return (
    <svg className={"logo " + className} width={size} height={size} viewBox="0 0 48 48" role="img" aria-label="Attendance">
      <defs>
        <linearGradient id={`at-bg-${uid}`} x1="0" y1="0" x2="48" y2="48" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#b4d84a" />
          <stop offset="1" stopColor="#5f8a14" />
        </linearGradient>
        <linearGradient id={`at-shine-${uid}`} x1="0" y1="0" x2="0" y2="48" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#fff" stopOpacity=".24" />
          <stop offset=".55" stopColor="#fff" stopOpacity="0" />
        </linearGradient>
      </defs>
      <rect width="48" height="48" rx="14" fill={`url(#at-bg-${uid})`} />
      <rect width="48" height="48" rx="14" fill={`url(#at-shine-${uid})`} />
      <rect x=".75" y=".75" width="46.5" height="46.5" rx="13.25" fill="none" stroke="#fff" strokeOpacity=".2" strokeWidth="1.5" />
      {/* calendar page */}
      <rect x="10" y="12" width="28" height="26" rx="4" fill="#fff" fillOpacity=".94" />
      <path d="M10 18a4 4 0 0 1 4-4h20a4 4 0 0 1 4 4v2H10v-2Z" fill="#5f8a14" fillOpacity=".3" />
      <path d="M17 9v6M31 9v6" stroke="#fff" strokeWidth="3" strokeLinecap="round" />
      {/* day dots */}
      <g fill="#5f8a14" fillOpacity=".4">
        <circle cx="17" cy="26" r="1.6" /><circle cx="24" cy="26" r="1.6" /><circle cx="31" cy="26" r="1.6" />
        <circle cx="17" cy="32" r="1.6" /><circle cx="31" cy="32" r="1.6" />
      </g>
      {/* today ticked */}
      <circle cx="24" cy="32" r="4.6" fill="#5f8a14" />
      <path d="M21.8 32.1l1.6 1.6 3-3.3" fill="none" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
