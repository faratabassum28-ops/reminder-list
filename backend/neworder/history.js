// Turns the exported sheet tabs into app records. Pure (no database), so it can be tested.
import { PIPELINES, stepIndex } from "./pipelines.js";
import { startRecord, logStep } from "./engine.js";
import { bookingKeyOf } from "./sync.js";

const dateOf = (v) => (v && typeof v === "object" && v.d ? new Date(Math.floor(v.d / 1000) * 1000) : null);
const text = (v) => (v == null || typeof v === "object" ? "" : String(v).trim());
const clean = (s) => s.replace(/\s+/g, " ").trim().toLowerCase();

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

  const out = [];
  rows.slice(h + 1).forEach((r, n) => {
    const cell = (i) => (i >= 0 ? text(r[i]) : "");
    const ts = dateOf(r[ix.ts]), phone = cell(ix.phone).replace(/\D/g, "");
    if (!ts || (!cell(ix.name) && !phone)) return;
    try {
      let rec = startRecord(p.id, { ts, anchor: dateOf(r[ix.anchor]) || undefined, holidays });
      while (rec.state === "open") {
        const i = stepIndex(p, rec.step), step = p.steps[i], b = blocks[i];
        const raw = text(r[b.status]);
        if (!raw) break;
        const at = dateOf(r[b.actual]) || dateOf(r[b.planned]) || ts;
        const next = dateOf(r[b.next]);
        const checks = (step.checks || []).filter((c) => { for (let k = b.planned; k < b.end; k++) if (head[k] === clean(c.replace("AiSensy", "Aisensy")) && r[k] === true) return true; return false; });
        const before = rec.step;
        rec = logStep(rec, { status: step.kind === "call" ? normalStatus(raw, step) : undefined, next: next && next > at ? next : null, at, checks, by: "Sheet import", holidays });
        if (rec.step === before) break;
      }
      const now = blocks[stepIndex(p, rec.step)];
      // keep the date the team saw in the sheet for the step that is still open
      const seen = now && dateOf(r[now.planned]);
      if (rec.state === "open" && seen && seen >= ts) rec.due = seen;
      delete rec.moveTo; delete rec.spawn;
      out.push({
        ...rec,
        dedupeKey: `${p.id}:${bookingKeyOf(ts, phone)}`,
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

export function readExport(data) {
  const holidays = holidaysFrom(data.tabs.Holidays);
  const problems = [];
  const records = PIPELINES.flatMap((p) => (data.tabs[p.sheetTab] ? recordsFromTab(p, data.tabs[p.sheetTab], { holidays: new Set(holidays), problems }) : []));
  return { records, holidays, problems };
}
