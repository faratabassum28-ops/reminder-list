import React, { useId } from "react";

// Help Slip mark — a paper slip with a folded corner, three lines of text and a check.
// Terracotta tile, matching the Help Slip accent colour inside the app. Pure SVG.
export default function HelpSlipLogo({ size = 34, className = "" }) {
  const uid = useId().replace(/:/g, "");
  return (
    <svg className={"logo " + className} width={size} height={size} viewBox="0 0 48 48" role="img" aria-label="Help Slip">
      <defs>
        <linearGradient id={`hs-bg-${uid}`} x1="0" y1="0" x2="48" y2="48" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#f59a62" />
          <stop offset="1" stopColor="#c2491a" />
        </linearGradient>
        <linearGradient id={`hs-shine-${uid}`} x1="0" y1="0" x2="0" y2="48" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#fff" stopOpacity=".24" />
          <stop offset=".55" stopColor="#fff" stopOpacity="0" />
        </linearGradient>
      </defs>
      <rect width="48" height="48" rx="14" fill={`url(#hs-bg-${uid})`} />
      <rect width="48" height="48" rx="14" fill={`url(#hs-shine-${uid})`} />
      <rect x=".75" y=".75" width="46.5" height="46.5" rx="13.25" fill="none" stroke="#fff" strokeOpacity=".2" strokeWidth="1.5" />
      {/* slip of paper with a folded top-right corner */}
      <path d="M13 11a3 3 0 0 1 3-3h12l8 8v21a3 3 0 0 1-3 3H16a3 3 0 0 1-3-3V11Z" transform="translate(0 2)" fill="#fff" fillOpacity=".93" />
      <path d="M28 10v6a2 2 0 0 0 2 2h6" transform="translate(0 2)" fill="#c2491a" fillOpacity=".28" />
      {/* text lines */}
      <path d="M18 24h12M18 29h8" fill="none" stroke="#c2491a" strokeOpacity=".55" strokeWidth="2.2" strokeLinecap="round" />
      {/* check badge */}
      <circle cx="32" cy="34" r="7" fill="#c2491a" />
      <path d="M28.6 34.2l2.4 2.4 4.4-4.8" fill="none" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
