import { api } from "../api.js";

const send = (method) => (path, body) => api.no(path, { method, body: body === undefined ? undefined : JSON.stringify(body) });
export const noApi = { get: (p) => api.no(p), post: send("POST"), put: send("PUT"), patch: send("PATCH"), del: send("DELETE") };

export const fmtDate = (d) => (d ? new Date(d).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Kolkata" }) : "—");
// <input type="datetime-local"> and date values are read as India time, whatever the computer is set to
export const fromInput = (v) => (v ? new Date(`${v.length === 10 ? `${v}T00:00` : v}:00+05:30`).toISOString() : undefined);
export const toDay = (d) => (d ? new Date(+new Date(d) + 330 * 60000).toISOString().slice(0, 10) : "");
