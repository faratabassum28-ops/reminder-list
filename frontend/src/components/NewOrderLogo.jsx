import React, { useId } from "react";

// New Order FMS mark — three joined steps ending in a tick.
export default function NewOrderLogo({ size = 34, className = "" }) {
  const uid = useId().replace(/:/g, "");
  return (
    <svg className={"logo " + className} width={size} height={size} viewBox="0 0 48 48" role="img" aria-label="New Order FMS">
      <defs>
        <linearGradient id={`no-${uid}`} x1="0" y1="0" x2="48" y2="48" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#f0b14a" /><stop offset="1" stopColor="#a65a08" />
        </linearGradient>
      </defs>
      <rect width="48" height="48" rx="14" fill={`url(#no-${uid})`} />
      <path d="M13 34h8v-9h8v-9h7" fill="none" stroke="#fff" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="13" cy="34" r="3.5" fill="#fff" />
      <path d="M31 16l4 4 6-8" fill="none" stroke="#fff" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
