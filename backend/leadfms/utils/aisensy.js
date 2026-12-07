// AiSensy "API Campaign" client — no database, so it can be tested on its own.
// Docs: POST https://backend.aisensy.com/campaign/t1/api/v2
//   { apiKey, campaignName, destination, userName, source, templateParams: [...] }
// templateParams must have EXACTLY as many entries as the approved template has {{n}} variables, otherwise AiSensy rejects it.

export const ENDPOINT = process.env.AISENSY_ENDPOINT || "https://backend.aisensy.com/campaign/t1/api/v2"; // (the override exists only so tests can point at a fake server)

// AiSensy wants the number with its country code: +919876543210. A bare 10-digit number is taken as Indian.
export function destinationFor(phone) {
  const d = String(phone ?? "").replace(/\D/g, "");
  if (d.length === 10) return "+91" + d;
  if (d.length === 11 && d.startsWith("0")) return "+91" + d.slice(1);
  return d.length >= 10 ? "+" + d : "";
}

// A key pasted into Render/Vercel often carries a trailing newline, spaces or surrounding quotes — AiSensy then answers 401.
export const cleanKey = (k) => String(k ?? "").trim().replace(/^["'`]+|["'`]+$/g, "").trim();

// "priya sharma" -> "Priya" (the template says "Hi {{1}}")
export const firstName = (name) => {
  const w = String(name ?? "").trim().split(/\s+/)[0] || "";
  return w ? w[0].toUpperCase() + w.slice(1).toLowerCase() : "there";
};

// The four variables of the Mehakleen welcome template, in order:
//   {{1}} first name · {{2}} caller · {{3}} workshop start date & time · {{4}} private community (Zoom) link
export const welcomeParams = ({ name, caller, start, link }) => [firstName(name), String(caller || "").trim(), String(start || "").trim(), String(link || "").trim()];

// Tarot Mastery Retreat invitation (approved template ut_tmr_inv_ft_01) — five variables, in order:
//   {{1}} first name · {{2}} workshop name · {{3}} date · {{4}} time · {{5}} community link
export const tmrParams = ({ name, workshop, date, time, link }) => [firstName(name), String(workshop || "").trim(), String(date || "").trim(), String(time || "").trim(), String(link || "").trim()];

// Does this lead's "Workshop Name" mean the Tarot Mastery Retreat? `names` = comma / line separated list from Settings ("Tarot Mastery Retreat, TMR").
// Compared ignoring case, spaces and punctuation, so "tarot mastery retreat", "T.M.R" and "Tarot-Mastery-Retreat Dec" all match.
const squash = (s) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
export function isTmrWorkshop(workshop, names = "Tarot Mastery Retreat, TMR") {
  const w = squash(workshop);
  if (!w) return false;
  if (String(names).split(/[,\n;|]/).map(squash).filter(Boolean).some((n) => w === n || (n.length >= 8 && w.includes(n)))) return true;
  // Typed-by-hand variants that the exact names above miss: "TMR Dec 2026", "TMR Retreat", "Tarot Retreat", "Tarot Mastry Retreat"
  const raw = String(workshop).toLowerCase();
  return /(^|[^a-z0-9])tmr([^a-z0-9]|$)/.test(raw) || (/tarot/.test(w) && /retreat/.test(w));
}

export const buildBody = ({ apiKey, campaignName, phone, name, params, tags, media }) => ({
  apiKey, campaignName, destination: destinationFor(phone), userName: String(name || "").trim() || "Lead",
  source: "lead-fms", templateParams: params, ...(tags?.length ? { tags } : {}),
  ...(media?.url ? { media: { url: media.url, filename: media.filename || "header" } } : {}), // header image of a template that has one
});

// AiSensy can answer HTTP 200 and still say it did not send: {"success":"false","message":"…"}
const rejected = (txt) => { try { const j = JSON.parse(txt); return j && (j.success === false || String(j.success).toLowerCase() === "false"); } catch { return false; } };
const snippet = (t) => String(t ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// -> { ok, status, body } ; never throws. Retries network errors, 429 and 5xx (up to 3 tries).
export async function postCampaign(body, { fetchImpl = fetch, delayMs = 1500 } = {}) {
  let last = { ok: false, status: 0, body: "Not sent" };
  for (let a = 1; a <= 3; a++) {
    const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), 20_000);
    try {
      const res = await fetchImpl(ENDPOINT, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: ctrl.signal });
      const txt = await res.text();
      last = { ok: res.ok && !rejected(txt), status: res.status, body: snippet(txt) };
      if (res.ok || (res.status !== 429 && res.status < 500)) return last; // success, or a request problem retrying cannot fix
    } catch (e) {
      last = { ok: false, status: 0, body: e?.name === "AbortError" ? "AiSensy took longer than 20 seconds to answer" : `Could not reach AiSensy (${e?.cause?.code || e?.message || "network error"})` };
    } finally { clearTimeout(timer); }
    if (a < 3) await wait(delayMs * a);
  }
  return last;
}
