// Turns the exported sheet tabs into app records. Pure (no database), so it can be tested.
import { PIPELINES, stepIndex } from "./pipelines.js";
import { startRecord, logStep } from "./engine.js";
import { bookingKeyOf } from "./sync.js";

const dateOf = (v) => (v && typeof v === "object" && v.d ? new Date(Math.floor(v.d / 1000) * 1000) : null);
const statusText = (v) => (v === false || /^false$/i.test(String(v)) ? "" : text(v));
const text = (v) => (v == null || typeof v === "object" ? "" : String(v).trim());
const clean = (s) => s.replace(/\s+/g, " ").trim().toLowerCase();
const safeDecode = (u) => { try { return decodeURIComponent(u.replace(/\+/g, " ")); } catch { return u; } };

export function holidaysFrom(rows = []) {
  return [...new Set(rows.map((r) => dateOf(r[0])).filter(Boolean).map((d) => new Date(+d + 330 * 60000).toISOString().slice(0, 10)))].sort();
}

function normalStatus(raw, step) {
  const s = raw.toLowerCase();
  const hit = step.statuses.find((x) => x.toLowerCase() === s);
  if (hit) return hit;
  if (["yes", "paid", "complete", "done"].includes(s)) return step.statuses.find((x) => x === "Complete" || x === "Paid");
  if (s === "failed") return "Failed";
  return "Call Again";
}

// The header row is the one that has a "Timestamp" cell (row 7 on the FMS tabs).
export function recordsFromTab(p, rows, { holidays = new Set(), problems = [] } = {}) {
  const h = rows.findIndex((r) => r.some((c) => text(c) === "Timestamp"));
  if (h < 0) throw new Error(`${p.sheetTab}: no header row with "Timestamp"`);
  const head = rows[h].map((c) => clean(text(c)));
  const planned = head.flatMap((c, i) => (c === "planned" ? [i] : []));
  if (planned.length !== p.steps.length) throw new Error(`${p.sheetTab}: expected ${p.steps.length} "Planned" columns, found ${planned.length}`);
  const first = (re) => head.findIndex((c, i) => i < planned[0] && re.test(c));
  const ix = { ts: first(/^timestamp$/), name: first(/^name/), email: first(/^email/), phone: first(/^phone/), program: first(/^program/), amount: first(/amount/), via: first(/paid through/), shot: first(/screenshot/), ref: first(/referred by/), notes: first(/notes/), anchor: first(/^lead time$/) };

  const blocks = planned.map((at, i) => {
    const end = planned[i + 1] ?? head.length;
    const find = (re) => { for (let c = at + 2; c < end; c++) if (re.test(head[c])) return c; return -1; };
    const status = find(/status|onbaording status/);
    return { planned: at, actual: at + 1, status: status >= 0 ? status : at + 2, next: find(/next planned/), end };
  });

  const out = [], seenKeys = new Map();
  rows.slice(h + 1).forEach((r, n) => {
    const cell = (i) => (i >= 0 ? text(r[i]) : "");
    const ts = dateOf(r[ix.ts]), phone = cell(ix.phone).replace(/\D/g, "");
    if (!ts || (!cell(ix.name) && !phone)) return;
    try {
      // Every step with anything recorded goes into the history, even when an earlier step was left blank.
      const log = [];
      let last = -1;
      blocks.forEach((b, i) => {
        const step = p.steps[i];
        const raw = statusText(r[b.status]), actual = dateOf(r[b.actual]);
        if (!raw && !actual) return;
        const next = dateOf(r[b.next]);
        const checks = (step.checks || []).filter((c) => { for (let k = b.planned; k < b.end; k++) if (head[k] === clean(c.replace("AiSensy", "Aisensy")) && r[k] === true) return true; return false; });
        log.push({ at: actual || dateOf(r[b.planned]) || ts, by: "Sheet import", src: "sheet", step: step.key, status: raw || "No status in sheet", note: "", due: dateOf(r[b.planned]), next, checks });
        if (raw) last = i;
      });

      let rec = startRecord(p.id, { ts, anchor: dateOf(r[ix.anchor]) || undefined, holidays });
      if (last >= 0) {
        // The latest step that has a status decides where the person is now.
        const step = p.steps[last], entry = log.find((l) => l.step === step.key);
        rec = logStep({ ...rec, step: step.key, due: entry.due || ts }, { status: step.kind === "call" ? normalStatus(entry.status, step) : undefined, next: entry.next && entry.next > entry.at ? entry.next : null, at: entry.at, by: "Sheet import", holidays });
        rec.lastStatus = entry.status;
      }
      const now = blocks[stepIndex(p, rec.step)];
      // keep the date the team saw in the sheet for the step that is still open
      const seen = now && dateOf(r[now.planned]);
      if (rec.state === "open" && seen && seen >= ts) rec.due = seen;
      rec.log = log;
      rec.checks = [...new Set(log.flatMap((l) => l.checks))];
      delete rec.moveTo; delete rec.spawn;
      // Two rows with the same time and phone are both kept.
      const base = `${p.id}:${bookingKeyOf(ts, phone)}`;
      const nth = (seenKeys.get(base) || 0) + 1;
      seenKeys.set(base, nth);
      out.push({
        ...rec,
        // emails inside the pre-filled form links of this row: the key its call responses carry
        linkEmails: [...new Set(r.flatMap((v) => (typeof v === "string" && /^https?:/.test(v) ? [safeDecode(v).match(EMAIL)?.[0]?.toLowerCase()] : [])).filter(Boolean))],
        dedupeKey: nth > 1 ? `${base}:${nth}` : base,
        name: cell(ix.name), email: cell(ix.email).toLowerCase(), phone, program: cell(ix.program),
        amount: parseFloat(cell(ix.amount).replace(/[^\d.]/g, "")) || 0, paidThrough: cell(ix.via),
        screenshot: /^https?:/i.test(cell(ix.shot)) ? cell(ix.shot) : "", referredBy: cell(ix.ref), notes: cell(ix.notes),
      });
    } catch (e) {
      problems.push(`${p.sheetTab} row ${h + n + 2}: ${e.message}`);
    }
  });
  return out;
}

// ---- call responses (the form-response tabs: who called, what happened, the notes) -------------------------------
const RESPONSE_TABS = { "Resp Onboarding": ["onboarding", "super"], "Due_payment_resp": ["due", "old"], "BS_followup": ["batch"], "AC_followup": ["accountability"], "IAF_followup": ["iaf"] };
const EMAIL = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i;
const last10 = (v) => { const d = String(v ?? "").replace(/\D/g, ""); return d.length >= 10 ? d.slice(-10) : ""; };

export function attachResponses(records, tabs) {
  const index = new Map();
  for (const r of records) for (const k of [r.email, last10(r.phone), ...(r.linkEmails || []), r.name && `name:${clean(r.name)}`]) if (k) { const id = `${r.pipeline}|${k}`; if (!index.has(id)) index.set(id, []); index.get(id).push(r); }

  const report = [];
  for (const [tab, pipes] of Object.entries(RESPONSE_TABS)) {
    const rows = tabs[tab];
    if (!rows?.length) continue;
    const head = rows[0].map((c) => clean(text(c)));
    const col = (re) => head.findIndex((c) => re.test(c));
    const ix = { ts: col(/^timestamp$/), by: col(/^email address$/), email: col(/^email$/), helper: col(/^helper/), name: col(/^name$/), phone: col(/^phone$/), program: col(/^program$/), step: col(/^(onboarding )?step$/), status: col(/status$/), next: col(/^next planned/), note: col(/^notes/) };
    let matched = 0, byName = 0;
    const unmatched = [];
    rows.slice(1).forEach((row, n) => {
      const cell = (i) => (i >= 0 ? text(row[i]) : "");
      const at = dateOf(row[ix.ts]);
      if (!at && !cell(ix.status)) return;
      const email = ((cell(ix.email).match(EMAIL) || cell(ix.helper).match(EMAIL) || [])[0] || "").toLowerCase();
      const program = last10(cell(ix.program)) ? "" : clean(cell(ix.program));
      const phone = last10(cell(ix.phone)) || last10(cell(ix.program));
      // "New Due ..." / "Old Due ..." says which payment workflow a response belongs to
      const kind = `${cell(ix.email)} ${cell(ix.helper)}`;
      const wanted = tab !== "Due_payment_resp" ? pipes : /old due/i.test(kind) ? ["old"] : /new due/i.test(kind) ? ["due"] : pipes;
      let found = wanted.flatMap((pid) => [...(index.get(`${pid}|${email}`) || []), ...(index.get(`${pid}|${phone}`) || [])]);
      found = [...new Set(found)];
      // last resort: the name, only when it points to exactly one person (one phone number)
      let named = false;
      if (!found.length && cell(ix.name)) {
        const same = wanted.flatMap((pid) => index.get(`${pid}|name:${clean(cell(ix.name))}`) || []);
        if (new Set(same.map((r) => last10(r.phone))).size === 1) { found = same; named = true; }
      }
      const sameProgram = program ? found.filter((r) => clean(r.program) === program) : [];
      if (sameProgram.length) found = sameProgram;
      if (!at || !found.length) { unmatched.push(n + 2); return; }
      found.sort((a, b) => a.ts - b.ts);
      const rec = found.filter((r) => +r.ts <= +at + 864e5).pop() || found[0];
      const p = PIPELINES.find((x) => x.id === rec.pipeline);
      const no = Number((cell(ix.step).match(/\d+/) || [])[0]);
      const step = p.steps[no - 1]?.key || "sheet";
      const status = cell(ix.status) || "No status in sheet";
      const entry = { at, by: cell(ix.by) || "Sheet import", src: "sheet", step, status, note: cell(ix.note), due: null, next: dateOf(row[ix.next]), checks: [] };
      // the same call already read from the workflow tab: add the caller and note to it instead of listing it twice
      const twin = rec.log.find((l) => !l.response && l.step === step && clean(l.status) === clean(status) && Math.abs(l.at - at) < 2 * 864e5);
      if (twin) Object.assign(twin, { by: entry.by, note: entry.note, next: twin.next || entry.next, response: true });
      else rec.log.push({ ...entry, response: true });
      matched++;
      if (named) byName++;
    });
    report.push({ tab, matched, byName, unmatched });
  }
  for (const r of records) { r.log.sort((a, b) => a.at - b.at); for (const l of r.log) delete l.response; delete r.linkEmails; }
  return report;
}

// Every non-empty row of every tab, exactly as exported, so nothing in the sheet is lost.
export function archiveRows(tabs) {
  const out = [];
  for (const [tab, rows] of Object.entries(tabs)) {
    rows.forEach((row, i) => {
      if (!row.some((v) => v !== "" && v !== null && v !== false)) return;
      const cells = row.map((v) => dateOf(v) || v);
      const strings = row.filter((v) => typeof v === "string" || typeof v === "number").map(String);
      const emails = [...new Set(strings.flatMap((v) => (v.match(EMAIL) || []).slice(0, 1)).map((v) => v.toLowerCase()))];
      const phones = [...new Set(strings.filter((v) => /^[+\d][\d\s-]{8,15}$/.test(v)).map(last10).filter(Boolean))];
      out.push({ tab, row: i + 1, cells, emails, phones });
    });
  }
  return out;
}

export function readExport(data) {
  const holidays = holidaysFrom(data.tabs.Holidays);
  const problems = [];
  const records = PIPELINES.flatMap((p) => (data.tabs[p.sheetTab] ? recordsFromTab(p, data.tabs[p.sheetTab], { holidays: new Set(holidays), problems }) : []));
  const responses = attachResponses(records, data.tabs);
  return { records, holidays, problems, responses };
}
