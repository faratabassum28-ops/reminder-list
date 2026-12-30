// New bookings: reads the same Apps Script web app that Lead FMS uses (sheet tab "All New Booking"), so the sheet needs no new script.
// Every booking made after "bookings from" becomes an Onboarding record (and, if switched on, an Accountability Calls record).
import { getCfg, setCfg, addRecord } from "./service.js";
import { NoConfig } from "./models.js";

export const isScriptUrl = (u) => /^https:\/\/script\.google\.com\/(a\/[^/]+\/)?macros\/s\/[\w-]+\/exec$/.test(u);
export const bookingKeyOf = (ts, phone) => `${+ts}:${String(phone).replace(/\D/g, "").slice(-10)}`;
export const parseIst = (s) => {
  const m = String(s || "").match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[ ,]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  return m ? new Date(Date.UTC(+m[3], +m[2] - 1, +m[1], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)) - 330 * 60000) : null;
};

export async function importRows(rows, cfg) {
  const head = (rows[0] || []).map((h) => String(h).trim().toLowerCase());
  const col = (re) => head.findIndex((h) => re.test(h));
  const ix = { ts: col(/timestamp/), name: col(/name/), email: col(/email/), phone: col(/phone/), program: col(/program/), amount: col(/amount/), via: col(/paid.*through|through|method/) };
  if (ix.phone < 0 || ix.ts < 0) throw new Error("The booking script did not return Timestamp and Phone columns");
  const from = new Date(cfg.bookingFrom);
  let added = 0;
  for (const r of rows.slice(1)) {
    const cell = (i) => (i >= 0 ? String(r[i] ?? "").trim() : "");
    const phone = cell(ix.phone).replace(/\D/g, ""), ts = parseIst(cell(ix.ts));
    if (phone.length < 10 || !ts || ts < from) continue;
    const person = { name: cell(ix.name), email: cell(ix.email), phone, program: cell(ix.program), amount: parseFloat(cell(ix.amount).replace(/[^\d.]/g, "")) || 0, paidThrough: cell(ix.via) };
    const key = bookingKeyOf(ts, phone);
    const made = await addRecord("onboarding", person, { cfg, ts, dedupeKey: `onboarding:${key}` });
    if (made) added++;
    if (cfg.autoAccountability) await addRecord("accountability", person, { cfg, ts, dedupeKey: `accountability:${key}`, fromCode: made?.code });
  }
  return added;
}

let running = false;
export async function syncBookings() {
  if (running) return { busy: true };
  running = true;
  const status = (v) => NoConfig.findByIdAndUpdate("sync", { v: { at: new Date(), ...v } }, { upsert: true });
  try {
    let cfg = await getCfg();
    if (!cfg.bookingUrl || !cfg.bookingKey) return { off: true };
    if (!cfg.bookingFrom) cfg = await setCfg({ bookingFrom: new Date().toISOString() });
    const since = +new Date(cfg.bookingFrom) - 864e5;
    const res = await fetch(`${cfg.bookingUrl}?token=${encodeURIComponent(cfg.bookingKey)}&since=${since}`, { signal: AbortSignal.timeout(60_000) });
    const body = await res.json().catch(() => null);
    if (!body?.ok) throw new Error(body?.error || `The booking script answered HTTP ${res.status}`);
    const added = await importRows(body.rows, cfg);
    await status({ ok: true, added });
    return { added };
  } catch (e) {
    await status({ ok: false, error: e.message });
    throw e;
  } finally { running = false; }
}
