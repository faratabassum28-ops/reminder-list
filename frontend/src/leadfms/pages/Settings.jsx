import React, { useCallback, useEffect, useState } from "react";
import TimeField24 from "../TimeField24.jsx";
import PageHeader from "../../components/PageHeader.jsx";
import PageLoader from "../../components/PageLoader.jsx";
import { api } from "../api.js";
import { useLeads } from "../LeadsContext.jsx";
import { dayCount, fmt, wsInfo } from "../leadUtils.js";
import { Panel } from "../ui.jsx";

const MAX_FU = 10;
const csv = (s) => s.split(",").map((x) => x.trim()).filter(Boolean);
const Check = ({ checked, onChange, children }) => <label className="ld-check"><input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} /> {children}</label>;
const Field = ({ label, hint, children }) => <label className="ld-field"><span className="ld-label">{label}</span>{children}{hint && <span className="ld-small">{hint}</span>}</label>;

// Intake sheet, follow-up schedule, statuses and automations.
export default function Settings() {
  const { cfg, load, sync, toast, leads, workshops } = useLeads();
  if (!cfg) return <PageLoader />;
  return <Form key={JSON.stringify(cfg.plan) + JSON.stringify(cfg.attPlan) + JSON.stringify(cfg.assign) + JSON.stringify(cfg.workshops) + JSON.stringify(cfg.wsDefault) + cfg.intakeSheet + cfg.sheetUrl + cfg.sheetToken + cfg.bookingUrl + cfg.bookingFrom} cfg={cfg} load={load} sync={sync} toast={toast} leads={leads} workshops={workshops} />;
}

function Form({ cfg, load, sync, toast, leads, workshops }) {
  const [c, setC] = useState(cfg), [st, setSt] = useState(cfg.statuses.join(", ")), [cs, setCs] = useState(cfg.closeStatuses.join(", "));
  const [saving, setSaving] = useState(false);
  const [log, setLog] = useState(null), [clearing, setClearing] = useState(false), [dnping, setDnping] = useState(false);
  const bringBackDnp = async () => {
    setDnping(true);
    try { const r = await api.ldReopenDnp(); await load(); toast(r.steps ? `${r.steps} DNP follow-up${r.steps > 1 ? "s" : ""} brought back on ${r.leads} lead${r.leads > 1 ? "s" : ""}` : "Nothing to bring back — every DNP lead already has its next call", "good"); }
    catch (e) { toast(e.message, "bad"); }
    setDnping(false);
  };
  const [tmrClearing, setTmrClearing] = useState(false);
  const clearTmr = async () => {
    if (!window.confirm("Remove the pending follow-up calls (FU2, FU3 ...) of all Tarot Mastery Retreat / TMR leads whose first call is done? FU1 is not touched. This cannot be undone.")) return;
    setTmrClearing(true);
    try { const r = await api.ldClearTmrFollowups(); await load(); toast(r.calls ? `${r.calls} TMR follow-up call${r.calls > 1 ? "s" : ""} removed on ${r.leads} lead${r.leads > 1 ? "s" : ""}` : "No pending TMR follow-ups found", "good"); }
    catch (e) { toast(e.message, "bad"); }
    setTmrClearing(false);
  };
  const clearOld = async () => {
    if (!window.confirm("Close ALL calls planned before today that are still not done? This cannot be undone.")) return;
    setClearing(true);
    try { const r = await api.ldClearDelayed(); await load(); toast(`Fresh start done — ${r.leads} old pending calls closed`, "good"); }
    catch (e) { toast(e.message, "bad"); }
    setClearing(false);
  };
  const loadLog = useCallback(() => api.ldImportLog().then(setLog).catch(() => setLog([])), []);
  useEffect(() => { loadLog(); }, [loadLog]);
  // every "import" click ends with the log refreshed — also when the import failed (that is logged too)
  const importNow = async () => { try { await sync(); } finally { await loadLog(); } };
  // lead follow-ups (FU1…) and attendee follow-ups (Day 1 / Day 2): up to 10 each
  const [toAll, setToAll] = useState(true);
  const edit = (key, i, k, v) => setC({ ...c, [key]: c[key].map((p, j) => (j === i ? { ...p, [k]: v } : p)) });
  const addStep = (key) => setC({ ...c, [key]: [...c[key], { days: (+c[key][c[key].length - 1]?.days || 0) + 1, time: c[key][c[key].length - 1]?.time || "11:00" }] });
  const dropStep = (key) => setC({ ...c, [key]: c[key].slice(0, -1) });
  const grew = c.plan.length !== cfg.plan.length || c.attPlan.length !== cfg.attPlan.length || JSON.stringify([c.workshops, c.wsDefault]) !== JSON.stringify([cfg.workshops, cfg.wsDefault]);
  const full = () => ({ ...c, statuses: csv(st), closeStatuses: csv(cs), applyToExisting: toAll });
  const save = async (after) => {
    setSaving(true);
    try {
      const r = await api.ldSaveConfig(full()); await load();
      toast(r.addedToLeads ? `Settings saved — follow-ups updated on ${r.addedToLeads} existing leads` : "Settings saved", "good");
      if (after) await after();
    }
    catch (e) { toast(e.message, "bad"); }
    setSaving(false);
  };
  const [test, setTest] = useState(null);
  const newKey = async () => { try { setC({ ...c, sheetToken: (await api.ldSheetKey()).token }); toast("Key made — press Save settings", "good"); } catch (e) { toast(e.message, "bad"); } };
  const copyScript = async () => {
    try { await navigator.clipboard.writeText((await api.ldSheetScript()).code); toast("Script copied — paste it in Apps Script", "good"); }
    catch (e) { toast(e.message.includes("Generate") ? e.message : "Couldn't copy — " + e.message, "bad"); }
  };
  const runTest = async () => { setTest(null); try { setTest(await api.ldSheetTest({ sheetUrl: c.sheetUrl, sheetToken: c.sheetToken, intakeSheet: c.intakeSheet })); } catch (e) { setTest({ ok: false, error: e.message }); } };
  return (
    <div className="page">
      <PageHeader title="Settings" subtitle="The intake sheet, the follow-up schedule and the automations" meta={<button type="button" className="ld-btn ld-btn-solid" disabled={saving} onClick={() => save()}>{saving ? "Saving…" : "Save settings"}</button>} />

      <Panel title="📥 Google Sheet ↔ website">
        <p className="ld-small" style={{ marginTop: 0 }}>
          <b>Morning person types only:</b> Timestamp · Lead Name · Lead Email · Lead Phone · UTW Date · Assigned To · <b>Workshop Name</b>.<br />
          A new workshop name typed in the sheet gets its own filter on every page automatically. After updating the script, run <code>setupSheet</code> once (it adds the Workshop Name column) and use <i>Deploy → Manage deployments → edit → New version</i>.<br />
          <b>The website fills back:</b> Level · Profession · City — on the same row, as soon as a caller updates the lead.
        </p>
        <div className="ld-steps">
          <div><b>1.</b> Make a secret key <button type="button" className="ld-btn" onClick={newKey}>🔑 Generate key</button> then <b>Save settings</b>.</div>
          <div><b>2.</b> In your Google Sheet open <i>Extensions → Apps Script</i>, paste the script, run <code>setupSheet</code> once, then run <code>setupInstantSync</code> once (new rows then reach this website within seconds), then <i>Deploy → New deployment → Web app</i> (Execute as <i>Me</i>, access <i>Anyone</i>).
            <div className="ld-actions" style={{ marginTop: 8 }}><button type="button" className="ld-btn" disabled={!cfg.sheetToken} onClick={copyScript}>📋 Copy Apps Script</button></div></div>
          <div><b>3.</b> Paste the Web app URL below, save, and press <b>Test connection</b>.</div>
        </div>
        <Field label="Secret key"><input className="ld-input" value={c.sheetToken || ""} onChange={(e) => setC({ ...c, sheetToken: e.target.value.trim() })} placeholder="Press “Generate key”" /></Field>
        <Field label="Google Apps Script Web app URL" hint="Looks like https://script.google.com/macros/s/…/exec. Your sheet stays private — only this link + the secret key can read it.">
          <input className="ld-input" value={c.sheetUrl || ""} placeholder="https://script.google.com/macros/s/…/exec" onChange={(e) => setC({ ...c, sheetUrl: e.target.value })} />
        </Field>
        {test && <div className={"ld-callout " + (test.ok ? "good" : "bad")}>{test.ok
          ? <>✅ Connected — {test.leadsInSheet} lead rows found.{test.missing.length > 0 && <> Missing columns: <b>{test.missing.join(", ")}</b>.</>}</>
          : <>⚠ {test.error}</>}</div>}
        {cfg.lastSync && <p className="ld-small">Last import: {fmt(cfg.lastSync.at)} — {cfg.lastSync.ok ? `${cfg.lastSync.added} new, ${cfg.lastSync.updated} updated` : <span className="ld-bad">{cfg.lastSync.error}</span>}. New rows arrive within seconds (and the site checks the sheet every minute as a backup); every new lead starts in <b>FU1, due now</b>; new rows never duplicate (a lead is matched by phone number, or by email if the phone is new) and blank cells never erase data.</p>}
        <p className="ld-small">Leads with a blank “Assigned To” are shared out by the <b>Automatic assignment</b> panel below.</p>
        <div className="ld-actions" style={{ marginTop: 12 }}>
          <button type="button" className="ld-btn" disabled={saving} onClick={runTest}>Test connection</button>
          <button type="button" className="ld-btn ld-btn-solid" disabled={saving} onClick={() => save(importNow)}>Save &amp; import now</button>
        </div>
        <details style={{ marginTop: 14 }}>
          <summary className="ld-small" style={{ cursor: "pointer" }}>Older option: read-only link (no write-back)</summary>
          <Field label="Google Sheet link" hint="Share as “Anyone with the link – Viewer”. Used only when the Web app URL above is empty. Level / Profession / City cannot be written back this way.">
            <input className="ld-input" value={c.intakeSheet} placeholder="https://docs.google.com/spreadsheets/d/…" onChange={(e) => setC({ ...c, intakeSheet: e.target.value })} />
          </Field>
        </details>
      </Panel>


      <AssignPanel c={c} setC={setC} leads={leads} saving={saving} onReshare={(q) => save(async () => {
        try { const r = await api.ldReshare(q); await load(); toast(r.moved ? `Shared out again — ${r.moved} of ${r.total} open leads moved` : `Nothing to move — all ${r.total} open leads are already split by the ratio`, "good"); }
        catch (e) { toast(e.message, "bad"); }
      })} />

      <WorkshopsPanel c={c} setC={setC} workshops={workshops} />

      <Panel title="Follow-up schedule">
        <p className="ld-small" style={{ marginTop: 0 }}>Days after the lead arrives, and the time of day (India time). Add up to {MAX_FU} follow-ups — each one shows up on Today / Delayed Follow-ups as soon as it is due.</p>
        <PlanRows rows={c.plan} label="FU" onEdit={(i, k, v) => edit("plan", i, k, v)} onAdd={() => addStep("plan")} onDrop={() => dropStep("plan")} />
        <div className="ld-subhead">Attendee follow-ups <span className="ld-small">(days after someone is marked present on a workshop day — the same plan for Day 1, 2 and 3; a workshop can use fewer, see Workshops above)</span></div>
        <PlanRows rows={c.attPlan} label="AFU" onEdit={(i, k, v) => edit("attPlan", i, k, v)} onAdd={() => addStep("attPlan")} onDrop={() => dropStep("attPlan")} />
        {grew && <Check checked={toAll} onChange={setToAll}><span>Also add the new follow-up to <b>all existing leads</b> (steps already in the past are scheduled for the next working slot; auto-closed leads stay closed)</span></Check>}
        <div className="ld-row" style={{ marginTop: 10 }}>Working hours
          <TimeField24 value={c.workStart} onChange={(v) => setC({ ...c, workStart: v })} label="Work start" /> to
          <TimeField24 value={c.workEnd} onChange={(v) => setC({ ...c, workEnd: v })} label="Work end" /></div>
        <p className="ld-small" style={{ marginTop: 6 }}>24-hour clock, India time (default 09:30 – 19:00). A call is due inside these hours and turns <b>overdue</b> once its time has passed — or when the day closes with it still not done.</p>
        <Check checked={c.skipSunday} onChange={(v) => setC({ ...c, skipSunday: v })}>Skip Sundays</Check>
      </Panel>

      <Panel title="Call status options">
        <Field label="Comma separated" hint="These become the one-tap buttons callers see."><input className="ld-input" value={st} onChange={(e) => setSt(e.target.value)} /></Field>
      </Panel>

      <Panel title="⚡ Automations">
        <Field label="Auto-close: statuses that cancel the remaining follow-ups (Connected always does, for that follow-up track)"><input className="ld-input" value={cs} onChange={(e) => setCs(e.target.value)} /></Field>
        <Field label="Escalate to admin when a follow-up is overdue by (hours)"><input className="ld-input ld-narrow" type="number" min="1" value={c.escalateHours} onChange={(e) => setC({ ...c, escalateHours: +e.target.value })} /></Field>
        <Field label="WhatsApp message template" hint="Use {name} and {caller}."><input className="ld-input" value={c.waTemplate} onChange={(e) => setC({ ...c, waTemplate: e.target.value })} /></Field>
      </Panel>

      <WhatsAppPanel c={c} setC={setC} cfg={cfg} statuses={csv(st)} toast={toast} saving={saving} />

      <Panel title="🧹 Fresh start">
        <p className="ld-small" style={{ marginTop: 0 }}>Closes every call that was planned before today and is still not done, so nothing is left over as "delayed". Each lead's next call (today or later) still comes up as normal. Leads whose last call was DNP are not closed — their pending calls move to the next slots. This cannot be undone.</p>
        <button type="button" className="ld-btn ld-btn-remove" disabled={clearing} onClick={clearOld}>{clearing ? "Clearing…" : "Clear all old pending calls"}</button>
      </Panel>

      <Panel title="🧹 TMR follow-ups">
        <p className="ld-small" style={{ marginTop: 0 }}>Removes the pending follow-up calls (FU2, FU3 ...) of every Tarot Mastery Retreat / TMR lead whose first call is already done. They leave Today / Delayed Follow-ups and Team Performance, and the DNP re-open does not bring them back. FU1 and calls already made are not touched. This cannot be undone.</p>
        <button type="button" className="ld-btn ld-btn-remove" disabled={tmrClearing} onClick={clearTmr}>{tmrClearing ? "Removing…" : "Remove TMR follow-up calls"}</button>
      </Panel>

      <Panel title="📞 DNP follow-ups">
        <p className="ld-small" style={{ marginTop: 0 }}>A lead whose last call was DNP (did not pick up) must keep getting FU2 and FU3. If such a lead shows no next call (it was closed by an old fresh start), this opens it again: the calls are planned from now, one working day apart, for leads of the last 30 days. Safe to press more than once.</p>
        <button type="button" className="ld-btn ld-btn-solid" disabled={dnping} onClick={bringBackDnp}>{dnping ? "Working…" : "Bring back DNP follow-ups"}</button>
      </Panel>

      <Panel title="📜 Import log">
        <p className="ld-small" style={{ marginTop: 0 }}>Every time someone imports from the sheet — when, who, and how many leads. The automatic 5-minute check is listed only when it brought in or changed leads.</p>
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>When</th><th>Who</th><th>Type</th><th>New leads</th><th>Updated</th><th>Rows in sheet</th><th>Result</th></tr></thead>
            <tbody>
              {(log || []).map((r) => (
                <tr key={r._id}>
                  <td>{new Date(r.at).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false, hourCycle: "h23" })}</td>
                  <td><b>{r.by || "—"}</b>{r.byEmail && <div className="ld-small">{r.byEmail}</div>}</td>
                  <td>{r.trigger === "manual" ? "Manual" : "Automatic"}</td>
                  <td><b>{r.added ?? 0}</b></td>
                  <td>{r.updated ?? 0}{r.byEmailMatched > 0 && <div className="ld-small">{r.byEmailMatched} matched by email</div>}</td>
                  <td>{r.rows ?? 0}</td>
                  <td className="ld-logres">{r.ok ? <span className="ld-pill ld-pill-done">Done</span> : <span className="ld-bad">Failed — {r.error}</span>}{r.note && <div className="ld-small">{r.note}</div>}</td>
                </tr>
              ))}
              {log && !log.length && <tr><td colSpan={7} className="empty-state">No imports yet — press “Save &amp; import now”.</td></tr>}
              {!log && <tr><td colSpan={7} className="empty-state">Loading…</td></tr>}
            </tbody>
          </table>
        </div>
      </Panel>
    </div>
  );
}

// one editable list of follow-up steps with "+ Add follow-up" (max 10) and "Remove last"
// ---------------------------------------------------------------------------
// Workshops: how many days each one runs (1 / 2 / 3) and how many follow-up calls follow each day.
// A workshop is listed here the moment its name shows up in the sheet. Not listed = the default row.
// ---------------------------------------------------------------------------
function WorkshopsPanel({ c, setC, workshops }) {
  const [add, setAdd] = useState("");
  const saved = c.workshops || [], max = c.attPlan.length, def = { days: 2, fu: 0, ...(c.wsDefault || {}) };
  const names = [...new Map([...workshops.map((w) => [w.name.toLowerCase(), { name: w.name, count: w.count }]), ...saved.map((w) => [w.name.toLowerCase(), { name: w.name, count: workshops.find((x) => x.name.toLowerCase() === w.name.toLowerCase())?.count || 0 }])]).values()];
  const put = (name, patch) => {
    const cur = wsInfo(c, name), have = saved.find((w) => w.name.toLowerCase() === name.toLowerCase());
    const next = { name, days: have?.days ?? cur.days, fu: have?.fu ?? 0, ...patch };
    // moving to a 1-day workshop: one follow-up is enough (the field is still editable afterwards)
    if (patch.days === 1 && patch.fu === undefined) next.fu = 0;
    setC({ ...c, workshops: [...saved.filter((w) => w.name.toLowerCase() !== name.toLowerCase()), next] });
  };
  const reset = (name) => setC({ ...c, workshops: saved.filter((w) => w.name.toLowerCase() !== name.toLowerCase()) });
  const addNew = () => {
    const name = add.replace(/\s+/g, " ").trim().slice(0, 80);
    if (!name) return;
    put(name, { days: def.days }); setAdd("");
  };
  const fuOptions = (days) => [0, ...Array.from({ length: max }, (_, i) => i + 1)].map((n) => <option key={n} value={n}>{n === 0 ? `Automatic (${days === 1 ? 1 : max})` : `${n} follow-up${n > 1 ? "s" : ""}`}</option>);
  const dayBtns = (val, onPick, label) => (
    <div className="ld-seg" role="group" aria-label={label}>
      {[1, 2, 3].map((n) => <button key={n} type="button" className={val === n ? "on" : ""} onClick={() => onPick(n)}>{n} day{n > 1 ? "s" : ""}</button>)}
    </div>
  );
  return (
    <Panel title="🎓 Workshops — days & follow-ups">
      <p className="ld-small" style={{ marginTop: 0 }}>
        Tell the site how long each workshop runs. A <b>3-day</b> workshop gets Day 1, Day 2 and Day 3 attendance and follow-ups; a <b>1-day</b> workshop only Day 1.
        <b> Follow-ups after each day</b> is how many calls an attendee gets — for a 1-day workshop FU1 is usually enough. “Automatic” means 1 for a 1-day workshop and the full attendee plan ({max}) for the others.
        Workshops appear here by themselves when their name is typed in the sheet. Press <b>Save settings</b> to apply — existing attendees' pending calls are adjusted too.
      </p>
      <div className="table-wrap">
        <table className="table ld-wstable">
          <thead><tr><th>Workshop</th><th>Leads</th><th>Runs for</th><th>Follow-ups after each day</th><th /></tr></thead>
          <tbody>
            {names.map((w) => {
              const info = wsInfo(c, w.name), have = saved.find((x) => x.name.toLowerCase() === w.name.toLowerCase());
              return (
                <tr key={w.name}>
                  <td><b>{w.name}</b>{!info.listed && <span className="ld-small"> · default</span>}</td>
                  <td>{w.count}</td>
                  <td>{dayBtns(info.days, (n) => put(w.name, { days: n }), w.name + " days")}</td>
                  <td><select className="ld-input" value={have?.fu || 0} onChange={(e) => put(w.name, { fu: +e.target.value })} aria-label={w.name + " follow-ups"}>{fuOptions(info.days)}</select></td>
                  <td>{have && <button type="button" className="link-btn" onClick={() => reset(w.name)}>Use default</button>}</td>
                </tr>
              );
            })}
            {!names.length && <tr><td colSpan={5} className="empty-state">No workshops yet — they appear here once leads arrive with a Workshop Name, or add one below.</td></tr>}
            <tr className="ld-wsdefault">
              <td><b>Any other workshop</b><div className="ld-small">the default</div></td><td />
              <td>{dayBtns(def.days, (n) => setC({ ...c, wsDefault: { ...def, days: n } }), "Default days")}</td>
              <td><select className="ld-input" value={def.fu || 0} onChange={(e) => setC({ ...c, wsDefault: { ...def, fu: +e.target.value } })} aria-label="Default follow-ups">{fuOptions(def.days)}</select></td><td />
            </tr>
          </tbody>
        </table>
      </div>
      <div className="ld-row" style={{ marginTop: 10 }}>
        <input className="ld-input" style={{ maxWidth: 280 }} value={add} onChange={(e) => setAdd(e.target.value)} onKeyDown={(e) => e.key === "Enter" && addNew()} placeholder="Add a workshop before its first lead…" aria-label="New workshop name" />
        <button type="button" className="ld-btn ld-btn-add" disabled={!add.trim()} onClick={addNew}>＋ Add workshop</button>
      </div>
    </Panel>
  );
}

function PlanRows({ rows, label, onEdit, onAdd, onDrop }) {
  return (
    <>
      {rows.map((p, i) => (
        <div className="ld-row" key={i}>
          <b className="ld-fu-label">{label}{i + 1}</b>
          <input className="ld-input ld-narrow" type="number" min="0" max="365" value={p.days} onChange={(e) => onEdit(i, "days", e.target.value === "" ? "" : +e.target.value)} aria-label={`${label}${i + 1} days`} /> days at
          <TimeField24 value={p.time} onChange={(v) => onEdit(i, "time", v)} label={`${label}${i + 1} time`} />
        </div>
      ))}
      <div className="ld-actions" style={{ margin: "4px 0 12px" }}>
        <button type="button" className="ld-btn ld-btn-add" disabled={rows.length >= MAX_FU} onClick={onAdd}>＋ Add follow-up</button>
        {rows.length > 1 && <button type="button" className="ld-btn ld-btn-remove" onClick={onDrop}>Remove last</button>}
        <span className="ld-small">{rows.length} of {MAX_FU}</span>
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// Automatic assignment: one block per column — new leads, Day 1 calls, Day 2 calls.
// Off / Manual / Auto, who takes part, their share, and who is present today.
// ---------------------------------------------------------------------------
const QUEUES = [
  ["new", "New leads", "Leads that arrive from the sheet with a blank “Assigned To”"],
  ["d1", "Day 1 attendees", "The calls after someone is marked present on Day 1"],
  ["d2", "Day 2 attendees", "The calls after someone is marked present on Day 2"],
  ["d3", "Day 3 attendees", "The calls after someone is marked present on Day 3 (3-day workshops)"],
];
const HINT = {
  new: { off: "Nothing is shared automatically. New leads keep the sheet's Assigned To, or stay unassigned.", manual: "New leads without an Assigned To wait for an admin to assign them (Leads → select → Assign).", auto: "New leads without an Assigned To are shared out by the ratio below, among the people who are present." },
  d1: { off: "Day 1 calls stay with the caller who owns the lead.", manual: "Day 1 calls stay with the lead's caller until an admin changes them.", auto: "Day 1 calls are shared out by the ratio below (the lead's own caller keeps them when “keep with the same person” is on)." },
  d2: { off: "Day 2 calls stay with the caller who owns the lead.", manual: "Day 2 calls stay with the lead's caller until an admin changes them.", auto: "Day 2 calls are shared out by the ratio below (the lead's own caller keeps them when “keep with the same person” is on)." },
  d3: { off: "Day 3 calls stay with the caller who owns the lead.", manual: "Day 3 calls stay with the lead's caller until an admin changes them.", auto: "Day 3 calls are shared out by the ratio below (the lead's own caller keeps them when “keep with the same person” is on)." },
};
function AssignPanel({ c, setC, leads, saving, onReshare }) {
  const [team, setTeam] = useState(null);
  useEffect(() => { api.ldTeam().then(setTeam).catch(() => setTeam([])); }, []);
  const A = c.assign;
  const people = (team || []).filter((p) => p.active).map((p) => ({ ...p, leadName: (p.leadName || p.name || "").trim() })).filter((p) => p.leadName).filter((p, i, a) => a.findIndex((x) => x.leadName.toLowerCase() === p.leadName.toLowerCase()) === i);
  const setQ = (k, patch) => setC({ ...c, assign: { ...A, queues: { ...A.queues, [k]: { ...A.queues[k], ...patch } } } });
  // everyone on the team, merged with what is saved. A column that was never set up starts with every caller ticked.
  const rowsOf = (k) => {
    const saved = A.queues[k].people || [];
    return people.map((p) => saved.find((s) => s.name.toLowerCase() === p.leadName.toLowerCase()) || { name: p.leadName, on: !saved.length && p.role === "caller", share: 1, present: true });
  };
  const roleOf = (n) => people.find((p) => p.leadName.toLowerCase() === n.toLowerCase())?.role;
  const edit = (k, name, patch) => setQ(k, { people: rowsOf(k).map((r) => (r.name === name ? { ...r, ...patch } : r)) });
  const copyTo = (k) => setC({ ...c, assign: { ...A, queues: Object.fromEntries(Object.entries(A.queues).map(([q, v]) => [q, q === k ? v : { mode: A.queues[k].mode, people: rowsOf(k) }])) } });
  // open work per person in each column: nobody has called yet
  const open = (k, name) => {
    const n = name.toLowerCase();
    return (leads || []).filter((l) => k === "new" ? !(l.fus || []).some((f) => f.actual) && (l.assignedTo || "").toLowerCase() === n
      : l["day" + k[1]] && !(l[`d${k[1]}Fus`] || []).some((f) => f.actual) && ((l[`d${k[1]}Assigned`] || l.assignedTo || "").toLowerCase() === n)).length;
  };
  return (
    <Panel title="👥 Automatic assignment">
      <p className="ld-small" style={{ marginTop: 0 }}>Decide how work is handed out. <b>Share</b> is a weight (2 = twice as many as 1), and un-ticking <b>Present</b> stops new work for that person today — for example when they are on leave. Leads an admin assigned by hand are never moved.</p>
      <Check checked={A.keepSame} onChange={(v) => setC({ ...c, assign: { ...A, keepSame: v } })}>When a lead moves to its Day 1 / Day 2 calls, keep it with the same person if they are ticked there too</Check>
      {QUEUES.filter(([k]) => k !== "d3" || dayCount(c, leads) >= 3).map(([k, title, sub]) => {
        const q = A.queues[k], rows = rowsOf(k), act = q.mode === "auto" ? rows.filter((r) => r.on && r.present && r.share > 0) : [], tot = act.reduce((s, r) => s + r.share, 0);
        return (
          <div className="ld-aq" key={k}>
            <div className="ld-aq-head">
              <div><b>{title}</b> <span className="ld-small">· {sub}</span></div>
              <div className="ld-seg" role="group" aria-label={title + " mode"}>
                {[["off", "Off"], ["manual", "Manual"], ["auto", "Auto"]].map(([m, t]) => <button key={m} type="button" className={q.mode === m ? "on" : ""} onClick={() => setQ(k, { mode: m, people: rowsOf(k) })}>{t}</button>)}
              </div>
            </div>
            <p className="ld-small ld-aq-hint">{HINT[k][q.mode]}</p>
            {team === null && <div className="ld-small">Loading people…</div>}
            {q.mode !== "off" && rows.map((r) => (
              <div key={r.name} className={"ld-aq-row" + (r.on ? " on" : "")}>
                <label className="ld-aq-who"><input type="checkbox" checked={r.on} disabled={q.mode !== "auto"} onChange={(e) => edit(k, r.name, { on: e.target.checked })} /> <b>{r.name}</b> <span className="ld-small">· {roleOf(r.name) === "admin" ? "admin" : "caller"}</span></label>
                {q.mode === "auto" && r.on && (
                  <>
                    <label className="ld-small">Share <input className="ld-input ld-share" type="number" min="1" max="100" value={r.share} onChange={(e) => edit(k, r.name, { share: e.target.value === "" ? "" : +e.target.value })} onBlur={(e) => !(+e.target.value >= 1) && edit(k, r.name, { share: 1 })} /></label>
                    <label className="ld-check" style={{ margin: 0 }}><input type="checkbox" checked={r.present} onChange={(e) => edit(k, r.name, { present: e.target.checked })} /> Present</label>
                    <span className="ld-count" title="Open now">{open(k, r.name)}</span>
                  </>
                )}
              </div>
            ))}
            {q.mode === "auto" && <div className="ld-aq-ratio">{act.length ? <>Ratio: {act.map((r) => `${r.name} ${Math.round((r.share / tot) * 100)}%`).join(" · ")}</> : <span className="ld-bad">Nobody is ticked and present — new work will stay unassigned.</span>}</div>}
            <div className="ld-actions" style={{ marginTop: 10 }}>
              <button type="button" className="ld-btn" disabled={saving || q.mode !== "auto" || !act.length} onClick={() => onReshare(k)} title="Saves these settings, then re-deals the open work of this column">Share out again</button>
              <button type="button" className="ld-btn" onClick={() => copyTo(k)}>Copy this to the other columns</button>
            </div>
          </div>
        );
      })}
      <p className="ld-small">Press <b>Save settings</b> to apply. Callers are matched by their <b>caller name</b> (Team page).</p>
    </Panel>
  );
}

// ---------------------------------------------------------------------------
// AiSensy: the automatic "we just connected" WhatsApp. The API key is a server environment variable (AISENSY_API_KEY) —
// it is never shown or stored here. Everything else is edited below and saved with "Save settings".
// ---------------------------------------------------------------------------
const WA_PILL = { sent: "ld-pill-done", failed: "ld-pill-over", skipped: "ld-pill-wait" };
function WhatsAppPanel({ c, setC, cfg, statuses, toast, saving }) {
  const a = c.aisensy || {}, keyOk = cfg.integrations?.aisensyKey, problems = cfg.integrations?.aisensyProblems || [];
  const set = (patch) => setC({ ...c, aisensy: { ...a, ...patch } });
  const d1 = a.d1 || {}, d1Problems = cfg.integrations?.day1Problems || [];
  const setD1 = (patch) => set({ d1: { ...d1, ...patch } });
  const d2 = a.d2 || {}, d2Problems = cfg.integrations?.day2Problems || [];
  const setD2 = (patch) => set({ d2: { ...d2, ...patch } });
  const [d2Phone, setD2Phone] = useState(""), [d2Testing, setD2Testing] = useState(false);
  const testD2 = async (pre = false) => {
    setD2Testing(true);
    try {
      const r = await api.ldWaDay2Test(d2Phone, pre);
      toast(r.status === "sent" ? (pre ? "Day 3 reminder test sent — check that WhatsApp" : "Day 3 test sent — check that WhatsApp") : r.reason || "Could not send", r.status === "sent" ? "good" : "bad");
    } catch (e) { toast(e.message, "bad"); }
    setD2Testing(false); loadLog();
  };
  const tmr = a.tmr || {}, tmrProblems = cfg.integrations?.tmrProblems || [];
  const setTmr = (patch) => set({ tmr: { ...tmr, ...patch } });
  const [tmrPhone, setTmrPhone] = useState(""), [tmrTesting, setTmrTesting] = useState(false);
  const testTmr = async () => {
    setTmrTesting(true);
    try {
      const r = await api.ldWaTmrTest(tmrPhone);
      toast(r.status === "sent" ? "Retreat test sent — check that WhatsApp" : r.reason || "Could not send", r.status === "sent" ? "good" : "bad");
    } catch (e) { toast(e.message, "bad"); }
    setTmrTesting(false); loadLog();
  };
  const catchUpTmr = async () => {
    if (!window.confirm("Send the Tarot Mastery Retreat invitation to every retreat lead already marked Connected who has not received it yet?\n\nThis uses the saved settings, so press Save settings first.")) return;
    setCatching("tmr");
    try {
      const r = await api.ldWaTmrCatchUp();
      toast(r.queued ? `${r.queued} message${r.queued === 1 ? "" : "s"} queued — watch the list below` : "Nobody is waiting — everyone who is Connected already got it", "good");
    } catch (e) { toast(e.message, "bad"); }
    setCatching(""); setTimeout(loadLog, 4000);
  };
  const [d1Phone, setD1Phone] = useState(""), [d1Testing, setD1Testing] = useState(false);
  const testD1 = async () => {
    setD1Testing(true);
    try {
      const r = await api.ldWaDay1Test(d1Phone);
      toast(r.status === "sent" ? "Day 1 test sent — check that WhatsApp" : r.reason || "Could not send", r.status === "sent" ? "good" : "bad");
    } catch (e) { toast(e.message, "bad"); }
    setD1Testing(false); loadLog();
  };
  // catch-up: send to everyone whose call is ALREADY saved as Connected but who never got the message (window rules still apply)
  const [catching, setCatching] = useState("");
  const catchUp = async (day) => {
    const what = day === 1 ? "the Day 2 invitation + replay to every lead whose Day 1 call was marked Connected in this launch" : "the Day 3 live message to every lead whose Day 2 call was marked Connected in this launch";
    if (!window.confirm(`Send ${what} who has not received it yet?\n\nThis uses the saved settings, so press Save settings first.`)) return;
    setCatching("d" + day);
    try {
      const r = await (day === 1 ? api.ldWaDay1CatchUp() : api.ldWaDay2CatchUp());
      toast(r.queued ? `${r.queued} message${r.queued === 1 ? "" : "s"} queued — watch the list below` : "Nobody is waiting — everyone who is Connected already got it", "good");
    } catch (e) { toast(e.message, "bad"); }
    setCatching(""); setTimeout(loadLog, 4000);
  };
  const [log, setLog] = useState(null), [phone, setPhone] = useState(""), [testing, setTesting] = useState(false);
  const loadLog = useCallback(() => api.ldWaLog().then(setLog).catch(() => setLog([])), []);
  useEffect(() => { loadLog(); }, [loadLog]);
  const test = async () => {
    setTesting(true);
    try {
      const r = await api.ldWaTest(phone);
      toast(r.status === "sent" ? "Test message sent — check that WhatsApp" : r.reason || "Could not send", r.status === "sent" ? "good" : "bad");
    } catch (e) { toast(e.message, "bad"); }
    setTesting(false); loadLog();
  };
  return (
    <Panel title="💬 WhatsApp welcome message (AiSensy)">
      <p className="ld-small" style={{ marginTop: 0 }}>
        {(a.trigger || "status") === "arrival" ? <>As soon as a new lead arrives in the sheet</> : <>When a caller saves a call as <b>{a.triggerStatus || "Connected"}</b></>}, the lead automatically gets the “We just connected — congratulations on signing up” WhatsApp.
        It is sent <b>once per lead</b>, and every attempt is listed below.
      </p>
      <div className={"ld-callout " + (keyOk ? "good" : "bad")}>
        {keyOk ? "✅ AiSensy API key found on the server." : <>⚠ The AiSensy API key is not set on the server. Add <code>AISENSY_API_KEY</code> in Render → Environment (AiSensy → Manage → API Key) and redeploy.</>}
      </div>
      {!!problems.length && <div className="ld-callout bad">⚠ Not ready to send yet (as last saved):<ul style={{ margin: "6px 0 0 18px" }}>{problems.map((p) => <li key={p}>{p}</li>)}</ul></div>}
      {!problems.length && <div className="ld-callout good">✅ Everything is set — the welcome message will go out automatically.</div>}
      <Check checked={!!a.enabled} onChange={(v) => set({ enabled: v })}>Send the welcome message automatically</Check>
      <Field label="Send when" hint="“A call is saved…” sends after the caller talks to the lead. “A new lead arrives” sends within a minute of the lead landing in the sheet. Either way: once per lead, and a failed send is retried automatically for 24 hours.">
        <select className="ld-input ld-narrow" value={a.trigger || "status"} onChange={(e) => set({ trigger: e.target.value })}>
          <option value="status">A call is saved with the status below</option>
          <option value="arrival">A new lead arrives in the sheet</option>
        </select>
      </Field>
      {(a.trigger || "status") === "status" && <Field label="Send when a call is saved as" hint="Only the lead's own follow-ups (FU1, FU2…) count — not Day 1 / Day 2 attendee calls.">
        <select className="ld-input ld-narrow" value={a.triggerStatus || "Connected"} onChange={(e) => set({ triggerStatus: e.target.value })}>
          {[...new Set([a.triggerStatus || "Connected", ...statuses])].map((x) => <option key={x}>{x}</option>)}
        </select>
      </Field>}
      <Field label="AiSensy campaign name" hint="AiSensy → Campaigns → your API campaign (it must be Live). Copy its name exactly.">
        <input className="ld-input" value={a.campaignName || ""} onChange={(e) => set({ campaignName: e.target.value })} placeholder="e.g. tarot_workshop_welcome" />
      </Field>
      <Field label="Workshop start date & time — template variable {{3}}" hint="Typed exactly as it should appear, e.g. “Sat, 15 Nov · 7:00 PM IST”. Left blank, each lead’s own UTW Date is used.">
        <input className="ld-input" value={a.startText || ""} onChange={(e) => set({ startText: e.target.value })} placeholder="Sat, 15 Nov · 7:00 PM IST" />
      </Field>
      <Field label="Default community / Zoom link — template variable {{4}}" hint="Must start with https://. A lead’s own “WhatsApp Link” column in the sheet is used first; this default is used for leads that have none.">
        <input className="ld-input" value={a.communityLink || ""} onChange={(e) => set({ communityLink: e.target.value })} placeholder="https://chat.whatsapp.com/…" />
      </Field>
      <details style={{ margin: "8px 0 12px" }}>
        <summary className="ld-small" style={{ cursor: "pointer" }}>The 4 template variables (must match the approved AiSensy template)</summary>
        <div className="ld-small" style={{ marginTop: 6, lineHeight: 1.7 }}>
          <b>{"{{1}}"}</b> lead’s first name · <b>{"{{2}}"}</b> the caller’s name · <b>{"{{3}}"}</b> start date &amp; time (above) · <b>{"{{4}}"}</b> community / Zoom link (above).<br />
          If a variable would be empty, nothing is sent and the reason is logged — a blank variable would make WhatsApp reject the message.
        </div>
      </details>
      <div className="ld-subhead">Tarot Mastery Retreat — lead call connected → invitation <span className="ld-small">(template ut_tmr_inv_ft_01)</span></div>
      <p className="ld-small" style={{ marginTop: 0 }}>
        When a caller saves one of a lead's <b>own calls (FU1, FU2…)</b> as <b>Connected</b> and the lead's <b>Workshop Name</b> is one of the names below, the lead gets the Tarot Mastery Retreat reminder instead of the generic welcome. Once per lead.
      </p>
      {!!tmrProblems.length && <div className="ld-callout bad">⚠ Retreat message not ready (as last saved):<ul style={{ margin: "6px 0 0 18px" }}>{tmrProblems.map((p) => <li key={p}>{p}</li>)}</ul></div>}
      {!tmrProblems.length && <div className="ld-callout good">✅ Retreat message is ready.</div>}
      <Check checked={tmr.enabled !== false} onChange={(v) => setTmr({ enabled: v })}>Send the Tarot Mastery Retreat message automatically</Check>
      <Field label="AiSensy campaign name" hint="The Live API campaign built on ut_tmr_inv_ft_01. Copy its name exactly.">
        <input className="ld-input" value={tmr.campaignName ?? "ut_tmr_inv_ft_01"} onChange={(e) => setTmr({ campaignName: e.target.value })} placeholder="ut_tmr_inv_ft_01" />
      </Field>
      <Field label="Workshop names that trigger it" hint="Separate with commas. Matched ignoring capitals, spaces and punctuation against the lead's Workshop Name.">
        <input className="ld-input" value={tmr.workshopNames ?? "Tarot Mastery Retreat, TMR"} onChange={(e) => setTmr({ workshopNames: e.target.value })} placeholder="Tarot Mastery Retreat, TMR" />
      </Field>
      <Field label="Workshop name — template variable {{2}}">
        <input className="ld-input" value={tmr.workshopName ?? "Tarot Mastery Retreat"} onChange={(e) => setTmr({ workshopName: e.target.value })} />
      </Field>
      <Field label="Date — template variable {{3}}" hint="Typed exactly as it should read in the message.">
        <input className="ld-input" value={tmr.dateText ?? "12th & 13th December (Saturday & Sunday)"} onChange={(e) => setTmr({ dateText: e.target.value })} />
      </Field>
      <Field label="Time — template variable {{4}}">
        <input className="ld-input" value={tmr.timeText ?? "10:00 to 18:00"} onChange={(e) => setTmr({ timeText: e.target.value })} />
      </Field>
      <Field label="Community link — template variable {{5}}" hint="Must start with https://">
        <input className="ld-input" value={tmr.communityLink ?? "https://chat.whatsapp.com/GjMMd3sUZvtArwCUuXMOFi"} onChange={(e) => setTmr({ communityLink: e.target.value })} />
      </Field>
      <Field label="Header image / video / document link" hint="Only if the template has a header file. Must start with https:// and open the file directly. Leave empty for a template with no header (AiSensy answers “Media URL Missing” when one is needed).">
        <input className="ld-input" value={tmr.mediaUrl || ""} onChange={(e) => setTmr({ mediaUrl: e.target.value })} placeholder="https://…/retreat.jpg" />
      </Field>
      <Field label="Stop sending after" hint="India date. After the retreat the message would be wrong, so nothing is sent later than this (default: the last retreat day). Leave empty for no limit.">
        <input type="date" className="ld-input ld-narrow" value={tmr.sendUntil ?? "2026-12-13"} onChange={(e) => setTmr({ sendUntil: e.target.value })} />
      </Field>
      <div className="ld-small" style={{ marginBottom: 8 }}><b>{"{{1}}"}</b> first name · <b>{"{{2}}"}</b> workshop name · <b>{"{{3}}"}</b> date · <b>{"{{4}}"}</b> time · <b>{"{{5}}"}</b> community link</div>
      <div className="ld-row">
        <input className="ld-input" style={{ maxWidth: 220 }} value={tmrPhone} onChange={(e) => setTmrPhone(e.target.value)} placeholder="Your number, e.g. 98xxxxxxxx" aria-label="Number for the retreat test message" />
        <button type="button" className="ld-btn" disabled={tmrTesting || saving || String(tmrPhone).replace(/\D/g, "").length < 10} onClick={testTmr}>{tmrTesting ? "Sending…" : "Send a retreat test"}</button>
        <span className="ld-small">Uses the <b>saved</b> settings — press Save settings first.</span>
      </div>
      <div className="ld-row" style={{ marginTop: 6 }}>
        <button type="button" className="ld-btn" disabled={!!catching || saving} onClick={catchUpTmr}>{catching === "tmr" ? "Queuing…" : "Send to everyone already connected (Retreat)"}</button>
        <span className="ld-small">For retreat leads whose call was saved as Connected before this was ready, or whose send failed.</span>
      </div>
      <div className="ld-subhead">Day 1 call connected → Day 2 invitation + replay <span className="ld-small">(template ut_utw_day2_invt_oncall_replay)</span></div>
      <p className="ld-small" style={{ marginTop: 0 }}>
        When a caller saves a <b>Day 1 attendee call</b> as <b>Connected</b>, the lead gets the Day 2 invitation with the Day 1 recording. Once per lead.
        The template says “today at 4:00 PM”, so it only goes out <b>on the Day 2 date below, before the cutoff</b> — otherwise it is skipped and the reason is logged.
      </p>
      {!!d1Problems.length && <div className="ld-callout bad">⚠ Day 1 message not ready (as last saved):<ul style={{ margin: "6px 0 0 18px" }}>{d1Problems.map((p) => <li key={p}>{p}</li>)}</ul></div>}
      {!d1Problems.length && <div className="ld-callout good">✅ Day 1 message is ready.</div>}
      <Check checked={!!d1.enabled} onChange={(v) => setD1({ enabled: v })}>Send the Day 1 → Day 2 invitation automatically</Check>
      <Field label="AiSensy campaign name (Day 1 message)" hint="The Live API campaign built on ut_utw_day2_invt_oncall_replay. Copy its name exactly.">
        <input className="ld-input" value={d1.campaignName || ""} onChange={(e) => setD1({ campaignName: e.target.value })} placeholder="e.g. ut_utw_day2_invt_oncall_replay" />
      </Field>
      <Field label="Day 2 date — update this every launch" hint="The message only sends on this date (India time).">
        <input type="date" className="ld-input ld-narrow" value={d1.day2Date || ""} onChange={(e) => setD1({ day2Date: e.target.value })} />
      </Field>
      <Field label="Stop sending at" hint="The recording link expires at 4:00 PM, so calls connected after this time send nothing. Default 16:00.">
        <TimeField24 value={d1.cutoff || "16:00"} onChange={(v) => setD1({ cutoff: v })} label="Day 2 stop time" />
      </Field>
      <Field label="Day 1 recording link — template variable {{3}}" hint="Must start with https://">
        <input className="ld-input" value={d1.recordingLink || ""} onChange={(e) => setD1({ recordingLink: e.target.value })} placeholder="https://lp.mysoulschool.in/utw-day1-replay" />
      </Field>
      <Field label="Day 2 session joining link — template variable {{4}}" hint="Must start with https://">
        <input className="ld-input" value={d1.joinLink || ""} onChange={(e) => setD1({ joinLink: e.target.value })} placeholder="https://link.mleen.in/zoomutw" />
      </Field>
      <div className="ld-small" style={{ marginBottom: 8 }}><b>{"{{1}}"}</b> first name · <b>{"{{2}}"}</b> caller’s name · <b>{"{{3}}"}</b> recording link · <b>{"{{4}}"}</b> joining link</div>
      <div className="ld-row">
        <input className="ld-input" style={{ maxWidth: 220 }} value={d1Phone} onChange={(e) => setD1Phone(e.target.value)} placeholder="Your number, e.g. 98xxxxxxxx" aria-label="Number for the Day 1 test message" />
        <button type="button" className="ld-btn" disabled={d1Testing || saving || String(d1Phone).replace(/\D/g, "").length < 10} onClick={testD1}>{d1Testing ? "Sending…" : "Send a Day 1 test"}</button>
        <span className="ld-small">Ignores the date window. Press Save settings first.</span>
      </div>
      <div className="ld-row" style={{ marginTop: 6 }}>
        <button type="button" className="ld-btn" disabled={!!catching || saving} onClick={() => catchUp(1)}>{catching === "d1" ? "Queuing…" : "Send to everyone already connected (Day 1)"}</button>
        <span className="ld-small">For Day 1 calls saved as Connected before this was ready. Only works on the Day 2 date, before the cutoff.</span>
      </div>
      <div className="ld-subhead">Day 2 call connected → Day 3 is live <span className="ld-small">(template ut_utw_day3_live_ft)</span></div>
      <p className="ld-small" style={{ marginTop: 0 }}>
        When a caller saves a <b>Day 2 attendee call</b> as <b>Connected</b>, the lead gets the Day 3 reminder (before the start time) or “Day 3 has started — join now” (inside the live window). Once per lead per Day 3 date.
        The template says Day 3 <b>has started</b>, so it only goes out <b>on the Day 3 date, inside the live window below</b> — otherwise it is skipped and the reason is logged.
      </p>
      {!!d2Problems.length && <div className="ld-callout bad">⚠ Day 3 message not ready (as last saved):<ul style={{ margin: "6px 0 0 18px" }}>{d2Problems.map((p) => <li key={p}>{p}</li>)}</ul></div>}
      {!d2Problems.length && <div className="ld-callout good">✅ Day 3 message is ready.</div>}
      <Check checked={!!d2.enabled} onChange={(v) => setD2({ enabled: v })}>Send the Day 3 live message automatically</Check>
      <Field label="AiSensy campaign name (Day 3 message)" hint="The Live API campaign built on ut_utw_day3_live_ft. Copy its name exactly.">
        <input className="ld-input" value={d2.campaignName || ""} onChange={(e) => setD2({ campaignName: e.target.value })} placeholder="e.g. ut_utw_day3_live_ft" />
      </Field>
      <Field label="AiSensy campaign name (Day 3 reminder — before the session starts)" hint="Optional. For the “Your Day 3 session is scheduled for today at 4:00 PM” template (ONE variable only: {{1}} name — the Zoom link link.mleen.in/zoomutw is typed into the template itself). Sent on the Day 3 date before the live window opens; once the window opens the “has started” message above is used instead. Leave empty to send nothing before the window.">
        <input className="ld-input" value={d2.preCampaignName || ""} onChange={(e) => setD2({ preCampaignName: e.target.value })} placeholder="e.g. ut_utw_day3_today_4pm" />
      </Field>
      <Field label="Day 3 date — update this every launch" hint="The message only sends on this date (India time).">
        <input type="date" className="ld-input ld-narrow" value={d2.day3Date || ""} onChange={(e) => setD2({ day3Date: e.target.value })} />
      </Field>
      <Field label="Live window — start and stop" hint="Sends only between these times. Set the start to when the Day 3 session begins.">
        <div className="ld-row">
          <TimeField24 value={d2.from || "16:00"} onChange={(v) => setD2({ from: v })} label="Day 3 start time" />
          <span className="ld-small">to</span>
          <TimeField24 value={d2.cutoff || "18:00"} onChange={(v) => setD2({ cutoff: v })} label="Day 3 stop time" />
        </div>
      </Field>
      <Field label="“Join Session:” line — template variable {{2}}" hint="Exactly what should appear after “Join Session:” in the message (the template’s sample shows [Date]).">
        <input className="ld-input" value={d2.sessionText || ""} onChange={(e) => setD2({ sessionText: e.target.value })} placeholder="https://link.mleen.in/zoomutw" />
      </Field>
      <Field label="Header image link (optional)" hint="The template has an image header. If the AiSensy campaign does not already hold the image, paste its https:// link here.">
        <input className="ld-input" value={d2.mediaUrl || ""} onChange={(e) => setD2({ mediaUrl: e.target.value })} placeholder="https://…/day3.jpg" />
      </Field>
      <div className="ld-small" style={{ marginBottom: 8 }}><b>{"{{1}}"}</b> first name · <b>{"{{2}}"}</b> “Join Session” line. The “Joining Link” button comes from the AiSensy campaign.</div>
      <div className="ld-row">
        <input className="ld-input" style={{ maxWidth: 220 }} value={d2Phone} onChange={(e) => setD2Phone(e.target.value)} placeholder="Your number, e.g. 98xxxxxxxx" aria-label="Number for the Day 3 test message" />
        <button type="button" className="ld-btn" disabled={d2Testing || saving || String(d2Phone).replace(/\D/g, "").length < 10} onClick={() => testD2(false)}>{d2Testing ? "Sending…" : "Send a Day 3 test"}</button>
        <button type="button" className="ld-btn" disabled={d2Testing || saving || !d2.preCampaignName || String(d2Phone).replace(/\D/g, "").length < 10} onClick={() => testD2(true)}>Send a Day 3 reminder test</button>
        <span className="ld-small">Ignores the date window. Press Save settings first.</span>
      </div>
      <div className="ld-row" style={{ marginTop: 6 }}>
        <button type="button" className="ld-btn" disabled={!!catching || saving} onClick={() => catchUp(2)}>{catching === "d2" ? "Queuing…" : "Send to everyone already connected (Day 2)"}</button>
        <span className="ld-small">For Day 2 calls saved as Connected before this was ready. Only works on the Day 3 date (before the live window it sends the reminder, inside it the live message).</span>
      </div>
      <div className="ld-row">
        <input className="ld-input" style={{ maxWidth: 220 }} value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="Your number, e.g. 98xxxxxxxx" aria-label="Number for the test message" />
        <button type="button" className="ld-btn" disabled={testing || saving || String(phone).replace(/\D/g, "").length < 10} onClick={test}>{testing ? "Sending…" : "Send a test message"}</button>
        <span className="ld-small">Uses the <b>saved</b> settings — press Save settings first.</span>
      </div>
      <div className="ld-subhead">Message log <span className="ld-small">(latest 100)</span> <button type="button" className="ld-btn" onClick={loadLog}>↻</button></div>
      <p className="ld-small" style={{ marginTop: 0 }}><b>Accepted</b> means AiSensy took the request. It does not confirm delivery on WhatsApp — check AiSensy for delivery failures.</p>
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th>When</th><th>Lead</th><th>Phone</th><th>Result</th><th>Detail</th><th>By</th></tr></thead>
          <tbody>
            {(log || []).map((m) => (
              <tr key={m._id}>
                <td>{fmt(m.at)}</td><td><b>{m.name || "—"}</b>{m.kind === "test" && <span className="ld-small"> · test</span>}{m.kind === "day1" && <span className="ld-small"> · Day 2 invite</span>}{m.kind === "day2" && <span className="ld-small"> · Day 3 live</span>}{m.kind === "day2-test" && <span className="ld-small"> · Day 3 live test</span>}{m.kind === "day1-test" && <span className="ld-small"> · Day 2 invite test</span>}{m.kind === "tmr" && <span className="ld-small"> · Retreat invite</span>}{m.kind === "tmr-test" && <span className="ld-small"> · Retreat test</span>}</td><td>{m.phone || "—"}</td>
                <td><span className={"ld-pill " + (WA_PILL[m.status] || "")}>{m.status === "sent" ? "accepted" : m.status}</span></td>
                <td className="ld-small">{m.error || (m.params?.length ? [`Hi ${m.params[0]}`, m.params[1] && (["welcome", "test", "day1", "day1-test"].includes(m.kind) ? `caller ${m.params[1]}` : m.params[1])].filter(Boolean).join(" · ") : "")}</td><td>{m.by || "—"}</td>
              </tr>
            ))}
            {log && !log.length && <tr><td colSpan={6} className="empty-state">No messages yet.</td></tr>}
            {!log && <tr><td colSpan={6} className="empty-state">Loading…</td></tr>}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}
