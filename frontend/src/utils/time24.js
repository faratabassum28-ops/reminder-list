// One place for every clock time shown in the apps: 24-hour (00:00 – 23:59), India time. Nothing here ever prints AM / PM.
const IST = "Asia/Kolkata";
const base = { hour: "2-digit", minute: "2-digit", hourCycle: "h23", hour12: false };
// "16:05"
export const clock24 = (d, timeZone = IST) => new Date(d).toLocaleTimeString("en-GB", { ...base, timeZone });
// "16 Dec, 16:05"  (withYear: "16 Dec 2026, 16:05")
export const stamp24 = (d, withYear = false, timeZone = IST) =>
  new Date(d).toLocaleString("en-GB", { day: "2-digit", month: "short", ...(withYear ? { year: "numeric" } : {}), ...base, timeZone }).replace(",", withYear ? "" : ",");
// "Wed 16:05"
export const dayClock24 = (d, timeZone = IST) => new Date(d).toLocaleString("en-GB", { weekday: "short", ...base, timeZone }).replace(",", "");
// "9:05" / "09:05" / minutes-after-midnight -> "09:05"
export const hhmm24 = (t) => {
  if (typeof t === "number") return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
  const m = /^(\d{1,2}):(\d{2})/.exec(String(t || ""));
  return m ? `${m[1].padStart(2, "0")}:${m[2]}` : "—";
};
