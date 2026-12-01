import React, { useEffect, useMemo, useRef, useState } from "react";
import { api } from "./api.js";
import { dealCounts, downloadCsv, wsInfo } from "./leadUtils.js";
import { TEMPLATE_HEADER, TEMPLATE_ROWS, chunk, dealNames, extractEntries, parseFile, parseText } from "./attendanceParse.js";

const CHECK_CHUNK = 1000; // numbers checked per request
const SAVE_CHUNK = 300; // leads marked per request
const n0 = (n) => Number(n || 0).toLocaleString("en-IN");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// a request that fails on a shaky connection is tried again twice before we give up on it
async function retry(fn, tries = 3) {
  for (let i = 0; ; i++) {
    try { return await fn(); } catch (e) { if (i >= tries - 1 || !e.network) throw e; await sleep(1200 * (i + 1)); }
  }
}

const SOURCES = [["file", "📄 Upload a file"], ["paste", "📋 Paste numbers"], ["sheet", "🔗 Google Sheet link"]];

// "Mark the people who attended Day N" in three calm steps:
//   1. Load   — paste them, upload a CSV / Excel file, or give a Google Sheet link (thousands are fine)
//   2. Check  — how many were found, how many are new, who was not found, which workshop they belong to
//   3. Share  — pick the team members and the ratio (2 : 1 : 1 …); the page shows exactly how many each person will get
// Nothing is saved until the last button, and big lists are saved in small batches with a progress bar.
export default function PasteAttendance({ d, cfg, workshops, workshop, toast, onDone }) {
  const [src, setSrc] = useState("file"), [text, setText] = useState(""), [file, setFile] = useState(null), [sheetUrl, setSheetUrl] = useState(() => { try { return localStorage.getItem("attSheetUrl") || ""; } catch { return ""; } });
  const [loaded, setLoaded] = useState(null); // result of the file / sheet: { label, ...extractEntries() }
  const [ws, setWs] = useState(workshop && !workshop.startsWith("__") ? workshop : "");
  const [check, setCheck] = useState(null), [busy, setBusy] = useState(false), [prog, setProg] = useState(null), [team, setTeam] = useState(null);
  const [rows, setRows] = useState([]), [keep, setKeep] = useState(false), [showShares, setShowShares] = useState(false), [showMissing, setShowMissing] = useState(false), [finished, setFinished] = useState(null), [showHelp, setShowHelp] = useState(false), [addNew, setAddNew] = useState(true);
  const run = useRef(0), doneIds = useRef(new Set()), fileInput = useRef(null), checkRef = useRef(null);

  const pasted = useMemo(() => (src === "paste" && text.trim() ? parseText(text) : null), [src, text]);
  const list = src === "paste" ? pasted : loaded;
  const entries = list?.entries || [];

  // follow the workshop chip at the top of the page
  useEffect(() => { if (workshop && !workshop.startsWith("__")) setWs(workshop); }, [workshop]);
  // a new list / workshop / day means the old check no longer applies (and any check still running is dropped)
  useEffect(() => { run.current++; doneIds.current = new Set(); setCheck(null); setShowMissing(false); setBusy(false); setProg(null); }, [list, ws, d]);
  // the list is checked by itself as soon as it is loaded (pasted text: a moment after the typing stops) — no extra button
  useEffect(() => {
    if (!entries.length) return undefined;
    const t = setTimeout(() => checkRef.current?.(), src === "paste" ? 800 : 60);
    return () => clearTimeout(t);
  }, [list, ws, d]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { api.ldTeam().then(setTeam).catch(() => setTeam([])); }, []);

  // people to choose from: everyone with a caller name. Start from what Settings → Automatic assignment says for this day;
  // a day that was never set up starts with every caller ticked, equal shares.
  useEffect(() => {
    if (!team) return;
    // a blank caller name means "use the account name" (same rule as the server), so nobody is dropped for having it blank
    const people = team.filter((p) => p.active).map((p) => ({ ...p, leadName: (p.leadName || p.name || "").trim() })).filter((p) => p.leadName).filter((p, i, a) => a.findIndex((x) => x.leadName.toLowerCase() === p.leadName.toLowerCase()) === i);
    const saved = cfg?.assign?.queues?.["d" + d]?.people || [];
    setRows(people.map((p) => {
      const s = saved.find((x) => x.name.toLowerCase() === p.leadName.toLowerCase());
      return { name: p.leadName, role: p.role, on: s ? !!s.on && s.present !== false : saved.length ? false : p.role === "caller", share: s?.share || 1 };
    }).sort((a, b) => (b.on - a.on) || (a.role === "admin") - (b.role === "admin") || a.name.localeCompare(b.name)));
  }, [team, d]); // eslint-disable-line react-hooks/exhaustive-deps

  const edit = (name, patch) => setRows((r) => r.map((x) => (x.name === name ? { ...x, ...patch } : x)));
  // simple mode: everyone ticked gets an equal part. "Give some people more" switches the individual amounts on.
  const chosen = rows.filter((r) => r.on && (showShares ? r.share > 0 : true)).map((r) => ({ ...r, share: showShares ? r.share : 1 }));
  // people in the list who are not registered anywhere yet: every identifier they gave came back "not found"
  const newPeople = useMemo(() => {
    if (!check || !list?.people) return [];
    const miss = new Set(check.missing);
    return list.people.filter((p) => p.ids.every((i) => miss.has(i)));
  }, [check, list]);
  const nNew = addNew ? newPeople.length : 0;
  const total = (check?.total || 0) + nNew, counts = dealCounts(total, chosen), sum = chosen.reduce((a, p) => a + p.share, 0);
  const countOf = (name) => { const i = chosen.findIndex((p) => p.name === name); return i < 0 ? 0 : counts[i]; };

  // ---- loading a list ----
  const pickFile = async (f) => {
    if (!f) return;
    setBusy(true); setLoaded(null); setFile(f.name);
    try { const r = await parseFile(f); setLoaded({ ...r, label: f.name }); if (!r.entries.length) toast("No phone numbers or emails found in that file", "bad"); }
    catch (e) { toast(e.message, "bad"); setFile(null); }
    setBusy(false);
  };
  const loadSheet = async () => {
    setBusy(true); setLoaded(null);
    try {
      const r = await api.ldAttendanceSheet(sheetUrl.trim());
      try { localStorage.setItem("attSheetUrl", sheetUrl.trim()); } catch { /* private mode: fine */ }
      const x = extractEntries(r.rows || []); setLoaded({ ...x, label: "Google Sheet" });
      if (!x.entries.length) toast("The sheet was read, but no phone numbers or emails were found in it", "bad");
    } catch (e) { toast(e.message, "bad"); }
    setBusy(false);
  };
  const switchSrc = (k) => { setSrc(k); setLoaded(null); setFile(null); };
  const downloadTemplate = () => downloadCsv("attendance-upload-template.csv", [TEMPLATE_HEADER, ...TEMPLATE_ROWS]);
  const copyTemplate = async () => {
    try { await navigator.clipboard.writeText([TEMPLATE_HEADER, ...TEMPLATE_ROWS].map((r) => r.join("\t")).join("\n")); toast("Template copied — open a new Google Sheet, click cell A1 and paste", "good"); }
    catch { toast("Could not copy — use “Download template” instead", "bad"); }
  };

  // ---- step 1: check (in chunks of 1,000) ----
  const doCheck = async () => {
    const my = ++run.current;
    setBusy(true); setFinished(null); setProg({ done: 0, total: entries.length, label: "Checking" });
    const agg = { total: 0, already: 0, other: 0, missing: [], notInDays: [], picked: [], seen: new Set() };
    try {
      let done = 0;
      for (const part of chunk(entries, CHECK_CHUNK)) {
        const r = await retry(() => api.ldPasteAttendance({ day: d, entries: part, workshop: ws, dryRun: true }));
        if (my !== run.current) return; // the list / workshop changed while checking
        for (const [id, f] of r.picked) { if (agg.seen.has(id)) continue; agg.seen.add(id); agg.picked.push([id, f]); if (f & 1) agg.already++; if (f & 2) agg.other++; }
        agg.missing.push(...r.missing); agg.notInDays.push(...r.notInDays);
        done += part.length; setProg({ done, total: entries.length, label: "Checking" });
      }
      const res = { total: agg.picked.length, already: agg.already, newly: agg.picked.length - agg.already, other: agg.other, missing: agg.missing, notInDays: agg.notInDays, picked: agg.picked };
      setCheck(res);
      if (!res.total && !res.missing.length && !res.notInDays.length) toast("Nothing found in this list", "bad");
    } catch (e) { if (my === run.current) toast(e.message, "bad"); }
    if (my === run.current) { setBusy(false); setProg(null); }
  };

  checkRef.current = doCheck;

  // ---- step 3: save (in batches of 300, each lead told exactly which caller it gets) ----
  const doSave = async () => {
    const my = ++run.current;
    setBusy(true);
    const picked = check.picked, people = addNew ? newPeople : [], grand = picked.length + people.length;
    // everyone who can be dealt (found people whose calls have not started + all the new people) gets one caller, by the ratio
    const dealable = picked.filter(([, f]) => !(f & 4)).map(([id]) => id), allKeys = [...dealable, ...people.map((p) => "p:" + p.ids[0])];
    const names = keep ? [] : dealNames(allKeys.length, chosen), dealt = {};
    allKeys.forEach((k, i) => { if (names[i]) dealt[k] = names[i]; });
    const todoIds = picked.map(([id]) => id).filter((id) => !doneIds.current.has(id)), todoNew = people.filter((p) => !doneIds.current.has("p:" + p.ids[0])), given = {};
    let created = 0, skipped = 0;
    setProg({ done: doneIds.current.size, total: grand, label: "Saving" });
    const merge = (r) => { created += r.created || 0; skipped += r.skipped || 0; for (const [k, v] of Object.entries(r.assigned || {})) given[k] = (given[k] || 0) + v; };
    try {
      for (const part of chunk(todoIds, SAVE_CHUNK)) {
        const sub = {}; part.forEach((id) => { if (dealt[id]) sub[id] = dealt[id]; });
        merge(await retry(() => api.ldPasteAttendance({ day: d, ids: part, dealt: sub, keep, workshop: ws }), 4));
        part.forEach((id) => doneIds.current.add(id));
        setProg({ done: doneIds.current.size, total: grand, label: "Saving" });
      }
      for (const part of chunk(todoNew, 200)) {
        const create = part.map((p) => ({ name: p.name, phone: p.phone, email: p.email, to: dealt["p:" + p.ids[0]] || "" }));
        merge(await retry(() => api.ldPasteAttendance({ day: d, create, keep, workshop: ws }), 4));
        part.forEach((p) => doneIds.current.add("p:" + p.ids[0]));
        setProg({ done: doneIds.current.size, total: grand, label: "Saving" });
      }
      const res = { marked: doneIds.current.size - skipped, created, given, missing: addNew ? [] : check.missing, notInDays: check.notInDays, day: d };
      doneIds.current = new Set();
      const parts = Object.entries(given).map(([n, c]) => `${n} ${n0(c)}`).join(" · ");
      toast(`Day ${d}: ${n0(res.marked)} marked${created ? ` (${n0(created)} new)` : ""}${parts ? " — " + parts : ""}`, "good");
      setFinished(res); setText(""); setLoaded(null); setFile(null); setCheck(null);
      await onDone();
    } catch (e) {
      toast(`${e.message}. ${n0(doneIds.current.size)} of ${n0(grand)} saved — press the button again to continue with the remaining ${n0(grand - doneIds.current.size)}.`, "bad");
    }
    if (my === run.current) { setBusy(false); setProg(null); }
    else setBusy(false);
  };

  const days = ws ? wsInfo(cfg, ws).days : null;
  const resumed = doneIds.current.size > 0 && !!check;
  const needWs = nNew > 0 && !ws, canGo = !!check && total > 0 && (keep || chosen.length > 0) && !needWs && !busy;
  const sheetOk = /^https:\/\/docs\.google\.com\/spreadsheets\/d\/[\w-]+/.test(sheetUrl.trim());
  const pct = prog && prog.total ? Math.min(100, Math.round((prog.done / prog.total) * 100)) : 0;

  const wsPicked = !!ws;
  return (
    <div className="ld-panel ld-flow" style={{ marginTop: 14 }}>
      <div className="ld-flow-title">
        <b>Add Day {d} attendees</b>
        <span className="ld-small">Do these 3 things, from top to bottom. Nothing is saved until you press the green Save button at the end.</span>
      </div>

      {/* ---------------- 1 ---------------- */}
      <section className="ld-step">
        <div className="ld-step-head"><span className="ld-step-n">1</span><b>Which workshop did these people attend?</b></div>
        <select id="ld-paste-ws" className="ld-input" style={{ maxWidth: 360 }} value={ws} onChange={(e) => setWs(e.target.value)} disabled={busy} aria-label="Workshop">
          <option value="">Not sure — use each person's latest registration</option>
          {workshops.map((w) => <option key={w.name} value={w.name}>{w.name}</option>)}
        </select>
        {days && d > days && <div className="ld-callout bad" style={{ marginTop: 8 }}>⚠ {ws} has only {days} day{days > 1 ? "s" : ""}, so Day {d} cannot be marked for it. Pick another workshop, or change its days in Settings → Workshops.</div>}
      </section>

      {/* ---------------- 2 ---------------- */}
      <section className="ld-step">
        <div className="ld-step-head"><span className="ld-step-n">2</span><b>Add the phone numbers of the people who came on Day {d}</b></div>
        <div className="range-pills" role="tablist" style={{ margin: "0 0 10px" }}>
          {SOURCES.map(([k, v]) => <button key={k} type="button" role="tab" aria-selected={src === k} className={"range-pill" + (src === k ? " range-pill-active" : "")} onClick={() => switchSrc(k)} disabled={busy}>{v}</button>)}
        </div>

        {src === "file" && (
          <div className="ld-bigdrop" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); pickFile(e.dataTransfer.files?.[0]); }}>
            <input ref={fileInput} type="file" accept=".csv,.tsv,.txt,.xlsx,.xlsm,text/csv" hidden onChange={(e) => { pickFile(e.target.files?.[0]); e.target.value = ""; }} />
            <div style={{ fontSize: 34, lineHeight: 1 }} aria-hidden="true">📄</div>
            <button type="button" className="ld-btn ld-btn-solid" style={{ fontSize: 15, padding: "10px 22px" }} onClick={() => fileInput.current?.click()} disabled={busy}>{file ? "Choose a different file" : "Choose your file"}</button>
            <div className="ld-small">{file ? <>✔ Selected: <b>{file}</b></> : "or drag your Excel / CSV file and drop it here"}</div>
          </div>
        )}
        {src === "paste" && (
          <textarea id="ld-paste" className="ld-textarea" rows={4} value={text} onChange={(e) => { setText(e.target.value); setFinished(null); }} placeholder={"Type or paste the phone numbers here, one under the other.\n9876543210\n9123456780"} aria-label={`Day ${d} attendees`} />
        )}
        {src === "sheet" && (
          <>
            <div className="ld-row">
              <input className="ld-input" style={{ flex: "1 1 360px", maxWidth: 620 }} value={sheetUrl} onChange={(e) => { setSheetUrl(e.target.value); setLoaded(null); }} placeholder="Paste the Google Sheet link here" aria-label="Google Sheet link" />
              <button type="button" className="ld-btn ld-btn-solid" disabled={!sheetOk || busy} onClick={loadSheet}>{busy && !loaded ? "Reading…" : "Read the sheet"}</button>
            </div>
            <p className="ld-small" style={{ margin: "6px 0 0" }}>In Google Sheets press <b>Share</b> → under “General access” choose <b>Anyone with the link</b> → <b>Viewer</b>, then copy the link and paste it above.</p>
          </>
        )}

        <div className="ld-example">
          <div className="ld-small"><b>What should my file look like?</b> Just one column with the heading <b>Phone</b>. Nothing else is needed.</div>
          <table className="ld-mini">
            <thead><tr><th>Phone</th></tr></thead>
            <tbody><tr><td>9876543210</td></tr><tr><td>9123456780</td></tr><tr><td>9988776655</td></tr></tbody>
          </table>
          <div className="ld-actions">
            <button type="button" className="ld-btn" onClick={downloadTemplate}>⬇ Download an example file</button>
            <button type="button" className="ld-btn" onClick={copyTemplate}>📋 Copy example for Google Sheets</button>
          </div>
        </div>

        {list && (
          <div className="ld-src-sum">
            <div className="ld-chips-row">
              <span className={"ld-pill " + (entries.length ? "ld-pill-done" : "ld-pill-over")}>{entries.length ? "✔" : "✖"} {n0(entries.length)} phone number{entries.length === 1 ? "" : "s"} read{list.label ? ` from ${list.label}` : ""}</span>
              {list.dupes > 0 && <span className="ld-pill ld-pill-wait">{n0(list.dupes)} repeated (counted once)</span>}
              {list.invalid.length > 0 && <span className="ld-pill ld-pill-over" title={list.invalid.slice(0, 12).join(", ")}>{n0(list.invalid.length)} not real phone numbers (left out)</span>}
            </div>
            {!entries.length && <p className="ld-small" style={{ margin: "6px 0 0" }}>We could not find any phone number. Check that your file has a column called <b>Phone</b>.</p>}
            {list.sci.length > 0 && <div className="ld-callout bad" style={{ marginTop: 8 }}>⚠ {n0(list.sci.length)} number{list.sci.length > 1 ? "s look" : " looks"} like <b>{list.sci[0]}</b>. Excel shortened them and the real digits are lost. In your sheet select the Phone column → Format → Number → <b>Plain text</b>, type the numbers again, and upload once more.</div>}
            {entries.length > 0 && <p className="ld-small ld-missing" style={{ marginBottom: 0 }}>First few: {entries.slice(0, 4).join(" · ")}{entries.length > 4 ? " …" : ""}</p>}
          </div>
        )}
        {busy && prog?.label === "Checking" && <><div className="ld-small" style={{ marginTop: 8 }}>Checking your list… {pct}%</div><div className="ld-prog" aria-label="Checking progress"><i style={{ width: pct + "%" }} /></div></>}
      </section>

      {finished && !check && (
        <div className="ld-callout good" style={{ marginTop: 12, fontSize: 14 }}>
          ✔ <b>Done.</b> {n0(finished.marked)} people are now marked as Day {finished.day} attendees{finished.created > 0 ? <> ({n0(finished.created)} of them were new)</> : ""}.
          {Object.keys(finished.given).length > 0 && <div style={{ marginTop: 4 }}>Callers: {Object.entries(finished.given).map(([n, c]) => `${n} ${n0(c)}`).join(" · ")}</div>}
          {finished.missing.length > 0 && <div style={{ marginTop: 4 }}>{n0(finished.missing.length)} phone number{finished.missing.length > 1 ? "s were" : " was"} not found. <button type="button" className="link-btn" onClick={() => downloadCsv(`day${finished.day}-not-found.csv`, [["Phone / Email not found"], ...finished.missing.map((x) => [x])])}>⬇ Download them</button></div>}
        </div>
      )}

      {check && (
        <>
          <section className="ld-step">
            <div className="ld-step-head"><span className="ld-step-n">✔</span><b>Here is what we found</b></div>
            <div className="ld-chips-row">
              <span className="ld-pill ld-pill-done">✔ {n0(check.total)} people found in the system</span>
              {check.already > 0 && <span className="ld-pill ld-pill-wait">{n0(check.already)} already marked for Day {d} before</span>}
              {check.other > 0 && <span className="ld-pill ld-pill-wait" title="They registered for a different workshop than the one you picked, so we use their latest registration">{n0(check.other)} registered for another workshop</span>}
              {newPeople.length > 0 && <span className={"ld-pill " + (addNew ? "ld-pill-done" : "ld-pill-over")}>{n0(newPeople.length)} not in the system yet</span>}
              {check.notInDays.length > 0 && <span className="ld-pill ld-pill-over">{n0(check.notInDays.length)} left out — their workshop has no Day {d}</span>}
            </div>
            {newPeople.length > 0 && (
              <>
                <label className="ld-check" style={{ marginTop: 8 }}><input type="checkbox" checked={addNew} onChange={(e) => setAddNew(e.target.checked)} /> Add the {n0(newPeople.length)} new people as Day {d} attendees too (recommended)</label>
                {needWs && <div className="ld-callout bad" style={{ marginTop: 6 }}>⚠ Go back to step 1 and choose the workshop — new people are added under a workshop.</div>}
              </>
            )}
            {check.missing.length > 0 && !addNew && (
              <p className="ld-small ld-missing">{n0(check.missing.length)} number{check.missing.length > 1 ? "s" : ""} will be skipped. <button type="button" className="link-btn" onClick={() => setShowMissing((v) => !v)}>{showMissing ? "Hide" : "Show"}</button> <button type="button" className="link-btn" onClick={() => downloadCsv(`day${d}-not-found.csv`, [["Phone / Email not found"], ...check.missing.map((x) => [x])])}>⬇ Download</button>
                {showMissing && <><br />{check.missing.slice(0, 200).join(", ")}{check.missing.length > 200 ? ` … +${n0(check.missing.length - 200)} more` : ""}</>}</p>
            )}
            {check.notInDays.length > 0 && <p className="ld-small ld-missing">{check.notInDays.slice(0, 6).join(" · ")}{check.notInDays.length > 6 ? ` +${n0(check.notInDays.length - 6)} more` : ""}</p>}
          </section>

          {total > 0 && (
            <section className="ld-step">
              <div className="ld-step-head"><span className="ld-step-n">3</span><b>Who will call these {n0(total)} people?</b></div>
              <label className="ld-check"><input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} /> Do not change callers — each person stays with the caller who already has them</label>
              {!keep && (
                <>
                  <p className="ld-small" style={{ margin: "6px 0" }}>Tick the people who are working today. The {n0(total)} calls are shared <b>equally</b> between them. The numbers on the right show how many calls each person gets.</p>
                  {team === null && <div className="ld-small">Loading your team…</div>}
                  {team !== null && !rows.length && <div className="ld-callout bad" style={{ marginTop: 6 }}>⚠ No callers found. Open the hub's Users page, tick Lead FMS for each caller (and make sure they are active), then press Start again. Or tick “Do not change callers” above to save without sharing.</div>}
                  <div className="ld-deal">
                    {rows.map((r) => {
                      const n = countOf(r.name), pc = r.on && sum ? Math.round((chosen.find((c) => c.name === r.name)?.share / sum) * 100) : 0;
                      return (
                        <div key={r.name} className={"ld-deal-row" + (r.on ? " on" : "")}>
                          <label className="ld-aq-who"><input type="checkbox" checked={r.on} onChange={(e) => edit(r.name, { on: e.target.checked })} /> <b>{r.name}</b>{r.role === "admin" && <span className="ld-small"> · admin</span>}</label>
                          {r.on ? (
                            <>
                              {showShares && (
                                <span className="ld-stepper-n" role="group" aria-label={`Share for ${r.name}`}>
                                  <button type="button" className="ld-btn" onClick={() => edit(r.name, { share: Math.max(1, r.share - 1) })} aria-label="Less">−</button>
                                  <input className="ld-input ld-share" type="number" min="1" max="100" value={r.share} onChange={(e) => edit(r.name, { share: e.target.value === "" ? "" : Math.max(1, Math.min(100, +e.target.value)) })} onBlur={(e) => !(+e.target.value >= 1) && edit(r.name, { share: 1 })} />
                                  <button type="button" className="ld-btn" onClick={() => edit(r.name, { share: Math.min(100, (+r.share || 0) + 1) })} aria-label="More">+</button>
                                </span>
                              )}
                              <span className="ld-deal-bar" aria-hidden="true"><i style={{ width: pc + "%" }} /></span>
                              <span className="ld-deal-n"><b>{n0(n)}</b> <span className="ld-small">calls</span></span>
                            </>
                          ) : <span className="ld-small">not working today</span>}
                        </div>
                      );
                    })}
                  </div>
                  {!chosen.length && <div className="ld-bad" style={{ marginTop: 6 }}>Tick at least one person.</div>}
                  <button type="button" className="link-btn" style={{ marginTop: 8 }} onClick={() => setShowShares((v) => !v)}>{showShares ? "Share equally again" : "Give some people more calls than others"}</button>
                </>
              )}
            </section>
          )}

          <div className="ld-actions" style={{ marginTop: 12 }}>
            <button type="button" className="ld-btn ld-btn-solid" style={{ fontSize: 15, padding: "11px 26px" }} disabled={!canGo} onClick={doSave}>
              {busy && prog?.label === "Saving" ? `Saving… ${pct}%` : resumed ? `Continue saving (${n0(total - doneIds.current.size)} left)` : keep ? `Save — mark ${n0(total)} people as Day ${d} attendees` : `Save — mark ${n0(total)} people and give them to the callers`}
            </button>
            <button type="button" className="ld-btn" disabled={busy} onClick={() => { setText(""); setLoaded(null); setFile(null); setCheck(null); }}>Start again</button>
          </div>
          {busy && prog?.label === "Saving" && (
            <>
              <div className="ld-prog" aria-label="Saving progress"><i style={{ width: pct + "%" }} /></div>
              <p className="ld-small" style={{ margin: "4px 0 0" }}>{n0(prog.done)} of {n0(prog.total)} saved — please keep this page open until it finishes.</p>
            </>
          )}
        </>
      )}
    </div>
  );
}
