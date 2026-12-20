import React, { useEffect, useState } from 'react';
import { api, useApi } from '../../api.js';
import { useToast } from '../../deskUi.jsx';
import { CopyButton, DEFAULT_TEMPLATE_PREVIEW, notifyDesk, useLabels } from './shared.jsx';
import { Info } from './deskKit.jsx';
import AssignSettings from './AssignSettings.jsx';

// Orders from before the start date that nobody has worked on: shown with a count and one button to clear them.
function StaleQueue() {
  const { data, reload } = useApi('/desk/stale-queue');
  const [busy, setBusy] = useState(false);
  const [toast, show] = useToast();
  if (!data) return null;
  const clear = async () => {
    if (!window.confirm(`Remove ${data.count} untouched orders placed before ${data.startFrom} from the queue? Orders anyone has called or updated are not touched. They stay visible under Shopify orders.`)) return;
    setBusy(true);
    try { const r = await api.post('/desk/stale-queue/clear'); notifyDesk(); reload(); show(`${r.removed} old orders removed from the queue.`); }
    catch (e) { show(e.message, 'err'); } finally { setBusy(false); }
  };
  return (
    <div className="sd-sum" style={{ marginTop: 12 }}>
      <b>{data.count}</b> untouched orders placed before <b>{data.startFrom}</b> (the saved start date) are still sitting in the queue.
      {data.count > 0 && <> <button type="button" className="btn ghost" disabled={busy} onClick={clear}>Remove them from the queue</button></>}
      <small style={{ display: 'block' }}>Save the start date first. Orders someone has already called or updated are never removed.</small>
    </div>
  );
}

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']; // 0 = Monday, as the server numbers them
const hm = (t) => { const [h, m] = String(t || '12:00').split(':').map(Number); return `${String(h).padStart(2, '0')}:${String(m || 0).padStart(2, '0')}`; };
const doneWord = (k, L) => { const v = String(L('btnDone') || '').trim(); return v && v.toLowerCase() !== 'done' ? v : ({ handover: 'Mark handed over' })[k] || 'Done'; };
const DQ_STAGES = [
  ['slip', 'stepSlip', 'An order enters this step the moment it is confirmed. Press Label done after the slip is printed and stuck on the box, then choose Shipway or Shiprocket. The AWB is fetched; if the service has none, the person types it.', false],
  ['manifest', 'stepManifest', 'Counted from when the Generate label step was marked done. The team creates one manifest per courier for the orders that have an AWB.', false],
  ['packed', 'stepPacked', 'Counted from when the order was put on a manifest. Mark packed is one tap: the AWB and manifest are already known. No photo needed.', false],
  ['handover', 'stepHandover', 'Counted from when the order was packed. The person selects the manifest and adds a photo of it; the order then moves to In-transit orders.', true],
];

// nameKey: this row's name can be changed right here (Settings is admin-only, on the screen and on the server).
const NameEdit = ({ k, def, names, setName }) => (
  <input type="text" className="sd-rename" maxLength={90} value={names[k] === undefined ? def : names[k]} placeholder={def} onChange={(e) => setName(k, e.target.value)} onBlur={(e) => { if (!e.target.value.trim()) setName(k, undefined); }} aria-label={`Name for ${def}`} title="Click to rename" />
);
const NumRow = ({ label, hint, value, onChange, unit, step = 'any', rename }) => (
  <div className="sd-set-row">
    <span>{rename ? <b className="sd-rowname"><NameEdit {...rename} /> <i>is due</i></b> : <b>{label}</b>}<small>{hint}</small></span>
    <span className="sd-num"><input type="number" min="0" step={step} value={value} onChange={(e) => onChange(e.target.value)} aria-label={`${label || 'Follow-up'} (${unit})`} /><em>{unit}</em></span>
  </div>
);

// Cancel reasons as chips: ✕ removes, the field adds, drag a chip to reorder. Same saved text as before (one reason per line).
function ReasonChips({ value, onChange }) {
  const list = String(value || '').split('\n').filter((x) => x.trim());
  const [text, setText] = useState(''); const [drag, setDrag] = useState(null);
  const commit = (arr) => onChange(arr.join('\n'));
  const add = () => { const t = text.trim(); if (!t || list.includes(t)) { setText(''); return; } commit([...list, t]); setText(''); };
  const drop = (to) => { if (drag === null || drag === to) return; const arr = [...list]; const [m] = arr.splice(drag, 1); arr.splice(to, 0, m); commit(arr); setDrag(null); };
  return (
    <div className="rs-chips">
      <div className="rs-list" role="list" aria-label="Cancellation reasons">
        {list.map((r, i) => (
          <span key={r} role="listitem" className={`rs-chip ${drag === i ? 'drag' : ''}`} draggable onDragStart={() => setDrag(i)} onDragOver={(e) => e.preventDefault()} onDrop={() => drop(i)} onDragEnd={() => setDrag(null)} title="Drag to reorder">
            <span className="rs-grip" aria-hidden="true">⋮⋮</span>{r}
            <button type="button" className="rs-x" onClick={() => commit(list.filter((_, j) => j !== i))} aria-label={`Remove ${r}`} title="Remove">✕</button>
          </span>
        ))}
        {list.length === 0 && <span className="muted">No reasons yet. Add one below.</span>}
      </div>
      <div className="rs-add">
        <input type="text" value={text} maxLength={120} placeholder="Add a reason" onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } }} aria-label="New cancellation reason" />
        <button type="button" className="btn ghost" onClick={add} disabled={!text.trim()}>Add</button>
      </div>
    </div>
  );
}

// One input per renameable name. Left empty (or equal to the original) it goes back to the original.
function NamesCard({ groups, defaults, names, setName, resetAll }) {
  const [find, setFind] = useState('');
  const needle = find.trim().toLowerCase();
  const changed = (k, def) => names[k] !== undefined && names[k] !== '' && names[k] !== def;
  return (
    <div className="sd-set-card" id="names">
      <h2>Names and labels <Info label="About names and labels">Rename anything you see on the desk: tabs, columns, buttons, outcomes. The new name appears everywhere straight after you save. Clear a box to get the original name back. Old history lines keep the words they were written with.</Info></h2>
      <input type="search" className="names-search" placeholder="Search names" value={find} onChange={(e) => setFind(e.target.value)} aria-label="Search names" />
      {groups.map((g) => {
        const items = g.items.filter(([k, def, hint]) => !needle || `${hint || ''} ${def} ${names[k] || ''}`.toLowerCase().includes(needle));
        if (!items.length) return null;
        const anyChanged = g.items.some(([k, def]) => changed(k, def));
        return (
          <details key={g.title} className="names-group" open={!!needle || anyChanged || undefined}>
            <summary><h3>{g.title}{anyChanged ? <i className="tab-dot amber" title="Some names changed" aria-label="Some names changed" /> : null}</h3></summary>
            <div className="names-grid">
              {items.map(([k, def, hint]) => (
                <label key={k} className="names-row"><span>{hint || def}{changed(k, def) ? <i className="tab-dot amber" title="Renamed" aria-label="Renamed" /> : null}<small>{names[k] && names[k] !== def ? `Original: ${def}` : ''}</small></span>
                  <input type="text" maxLength={90} value={names[k] === undefined ? '' : names[k]} placeholder={defaults[k] || def} onChange={(e) => setName(k, e.target.value)} aria-label={`Name for ${def}`} /></label>
              ))}
            </div>
          </details>
        );
      })}
      <button type="button" className="btn ghost" onClick={resetAll}>Reset every name to the original</button>
    </div>
  );
}

export default function DeskSettings() {
  const { L } = useLabels();
  const { data, reload } = useApi('/desk/config');
  const shop = useApi('/shopify/status').data;
  const dqData = useApi('/desk/dispatch/config');
  const [dq, setDq] = useState(null);
  const [f, setF] = useState(null);
  const [busy, setBusy] = useState(false);
  const [toast, show] = useToast();
  const [base, setBase] = useState({ f: null, dq: null });
  const [tab, setTab] = useState(() => ({ '#followups': 'followups', '#dispatch': 'dispatch', '#names': 'names', '#assign': 'assign' }[window.location.hash] || 'assign'));
  const [assignDirty, setAssignDirty] = useState(false);
  const pick = (t) => { setTab(t); try { window.history.replaceState(null, '', `#${t}`); } catch (e) { /* hash only */ } };
  useEffect(() => { if (data) { const nf = { names: { ...(data.labels || {}) }, confirmHours: data.confirmHours.map(String), pendingHours: data.pendingHours.map(String), cancelQueueHours: String(data.cancelQueueHours || 48), reasons: data.cancelReasons.join('\n'), requireScreenshot: data.requireScreenshot, partialVia: data.partialVia || 'shopify', template: data.whatsappTemplate, startFrom: data.startFrom }; setF(nf); setBase((b) => ({ ...b, f: JSON.stringify(nf) })); } }, [data]);
  useEffect(() => {
    const d = dqData.data; if (!d) return;
    const nd = ({ allowManualAwb: d.allowManualAwb !== false, workingDays: d.workingDays, holidays: d.holidays.join('\n'), stages: Object.fromEntries(Object.entries(d.stages).map(([k, v]) => [k, { ...v, dayOffset: String(v.dayOffset) }])) });
    setDq(nd); setBase((b) => ({ ...b, dq: JSON.stringify(nd) }));
  }, [dqData.data]);
  useEffect(() => { if (dq && window.location.hash === '#dispatch') document.getElementById('dispatch')?.scrollIntoView({ block: 'start' }); }, [!!dq]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!f || !dq) return <div className="empty">Loading…</div>;
  const setStage = (k, key, v) => setDq((x) => ({ ...x, stages: { ...x.stages, [k]: { ...x.stages[k], [key]: v } } }));
  const toggleDay = (i) => setDq((x) => ({ ...x, workingDays: x.workingDays.includes(i) ? x.workingDays.filter((d) => d !== i) : [...x.workingDays, i].sort() }));
  const set = (k, v) => setF((x) => ({ ...x, [k]: v }));
  const setAt = (k, i, v) => setF((x) => ({ ...x, [k]: x[k].map((y, j) => (j === i ? v : y)) }));
  const save = async () => {
    setBusy(true);
    try {
      const labels = Object.fromEntries(Object.keys(data.labelDefaults).map((k) => [k, f.names[k] || '']));
      await api.put('/desk/config', { labels, confirmHours: f.confirmHours.map(Number), pendingHours: f.pendingHours.map(Number), cancelQueueHours: Number(f.cancelQueueHours), cancelReasons: f.reasons.split('\n'), requireScreenshot: f.requireScreenshot, partialVia: f.partialVia, whatsappTemplate: f.template, startFrom: f.startFrom });
      await api.put('/desk/dispatch/config', {
        workingDays: dq.workingDays, holidays: dq.holidays.split(/[\s,]+/).filter(Boolean),
        allowManualAwb: dq.allowManualAwb,
        stages: Object.fromEntries(Object.entries(dq.stages).map(([k, v]) => [k, { dueTime: v.dueTime, dayOffset: Number(v.dayOffset), ...(k === 'handover' ? { requirePhoto: !!v.requirePhoto } : {}) }])),
      });
      notifyDesk(); window.dispatchEvent(new Event('desk-config-changed')); reload(); dqData.reload(); show('Settings saved. New timings apply to the next follow-up and to every order in the dispatch queue.');
    } catch (e) { show(e.message, 'err'); } finally { setBusy(false); }
  };
  const [h1, h2, h3] = f.confirmHours.map(Number); const [p1, p2, p3] = f.pendingHours.map(Number);
  const when = (h) => (h === 0 ? 'straight away' : `${h} h`);
  const setName = (k, v) => setF((x) => { const names = { ...x.names }; if (v === undefined) delete names[k]; else names[k] = v; return { ...x, names }; });
  const def = data.labelDefaults;
  const rn = (k) => ({ k, def: def[k], names: f.names, setName });
  const webhook = shop && shop.redirectUri ? shop.redirectUri.replace('/shopify/callback', '/webhook/shopify') : 'https://YOUR-SERVER/api/webhook/shopify';
  const bf = base.f ? JSON.parse(base.f) : f;
  const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
  const FU_KEYS = ['fu1', 'fu2', 'fu3', 'day1', 'day2', 'day3', 'tabConfirm', 'tabPending'];
  const pickKeys = (o, keys) => Object.fromEntries(keys.map((k) => [k, o[k]]));
  const dirtyBy = {
    followups: !same([f.confirmHours, f.pendingHours, f.cancelQueueHours, pickKeys(f.names, FU_KEYS)], [bf.confirmHours, bf.pendingHours, bf.cancelQueueHours, pickKeys(bf.names, FU_KEYS)]),
    dispatch: base.dq != null && JSON.stringify(dq) !== base.dq,
    messages: !same([f.reasons, f.template, f.requireScreenshot, f.partialVia, f.startFrom], [bf.reasons, bf.template, bf.requireScreenshot, bf.partialVia, bf.startFrom]),
    names: !same(f.names, bf.names),
    assign: assignDirty,
  };
  const settingsDirty = dirtyBy.followups || dirtyBy.dispatch || dirtyBy.messages || dirtyBy.names;
  const TABS = [['assign', 'Team assignment'], ['followups', 'Follow-up timing'], ['dispatch', 'Dispatch timing'], ['messages', 'Messages & reasons'], ['names', 'Names & labels'], ['shopify', 'Shopify connection']];
  const dirtyNames = TABS.filter(([k]) => k !== 'assign' && dirtyBy[k]).map(([, l]) => l);
  const discard = () => { setF(JSON.parse(base.f)); setDq(JSON.parse(base.dq)); };
  return (
    <div className="sd-body st-layout">
      <nav className="st-tabs" role="tablist" aria-orientation="vertical" aria-label="Desk settings">
        {TABS.map(([k, label]) => <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => pick(k)}>{label}{dirtyBy[k] ? <i className="tab-dot amber" title="Unsaved changes" aria-label="Unsaved changes" /> : null}</button>)}
      </nav>
      <div className="st-panel sd-settings">
        <div hidden={tab !== 'assign'}><h2 className="st-title">Team assignment</h2><AssignSettings onDirty={setAssignDirty} /></div>
        {tab === 'followups' && (<>
      <div className="sd-set-card" id="followups">
        <h2 className="sd-rowname"><NameEdit {...rn('tabConfirm')} /> <i>follow-ups</i></h2>
        <p className="cap">Click a name (like FU1) to rename it, then press Save settings. Every new order starts at {L('fu1')}. Press {L('actDnp')} and it waits for the next follow-up. After {L('fu3')} it moves to {L('tabPending')}. All times are in hours.</p>
        <NumRow label={`${L('fu1')} is due`} rename={rn('fu1')} hint="After the order is placed. 0 means the moment it arrives." value={f.confirmHours[0]} onChange={(v) => setAt('confirmHours', 0, v)} unit="hours" />
        <NumRow label={`${L('fu2')} is due`} rename={rn('fu2')} hint={`After ${L('fu1')} was marked ${L('actDnp')}.`} value={f.confirmHours[1]} onChange={(v) => setAt('confirmHours', 1, v)} unit="hours" />
        <NumRow label={`${L('fu3')} is due`} rename={rn('fu3')} hint={`After ${L('fu2')} was marked ${L('actDnp')}.`} value={f.confirmHours[2]} onChange={(v) => setAt('confirmHours', 2, v)} unit="hours" />
        <p className="sd-sum fu-example">An order placed at 10:00 is called {when(h1)} after it arrives, again {when(h2)} after the first {L('actDnp')}, and a third time {when(h3)} after the second.</p>
      </div>
      <div className="sd-set-card">
        <h2 className="sd-rowname"><NameEdit {...rn('tabPending')} /> <i>follow-ups</i></h2>
        <p className="cap">Also in hours, and counted the same way as above: each follow-up is due this many hours after the one before it was marked {L('actDnp')}. For example 48, 24, 24 means the first call two days after the order moved here, then a day later, then a day later. Orders are never cancelled automatically: an order nobody decided on goes to the {L('tabCancelq')} (see below).</p>
        <NumRow label={`${L('day1')} is due`} rename={rn('day1')} hint={`After it moved to ${L('tabPending')} (the last ${L('fu3')} ${L('actDnp')}).`} value={f.pendingHours[0]} onChange={(v) => setAt('pendingHours', 0, v)} unit="hours" />
        <NumRow label={`${L('day2')} is due`} rename={rn('day2')} hint={`After ${L('day1')} was marked ${L('actDnp')}.`} value={f.pendingHours[1]} onChange={(v) => setAt('pendingHours', 1, v)} unit="hours" />
        <NumRow label={`${L('day3')} is due`} rename={rn('day3')} hint={`After ${L('day2')} was marked ${L('actDnp')}.`} value={f.pendingHours[2]} onChange={(v) => setAt('pendingHours', 2, v)} unit="hours" />
        <NumRow label={`Move to ${L('tabCancelq')} after`} hint={`Counted from the moment the order moved to ${L('tabPending')}. The team then has to confirm or cancel it: nothing is cancelled automatically.`} value={f.cancelQueueHours} onChange={(v) => set('cancelQueueHours', v)} unit="hours" />
        <p className="sd-sum">An order still in {L('tabPending')} {f.cancelQueueHours || 48} hours after it moved there goes to the {L('tabCancelq')}. A {L('actDnp')} on {L('day3')} sends it there too, if that comes first.</p>
      </div>
        </>)}
        {tab === 'dispatch' && (<>
      <div className="sd-set-card" id="dispatch">
        <h2>Dispatch queue: working days</h2>
        <p className="cap">Deadlines below are counted in working days. A step that starts on a day off is planned for the next working day.</p>
        <div className="sd-chips" role="group" aria-label="Working days" style={{ margin: 0 }}>
          {DAYS.map((d, i) => <button key={d} type="button" aria-pressed={dq.workingDays.includes(i)} className={dq.workingDays.includes(i) ? 'on' : ''} onClick={() => toggleDay(i)}>{d}</button>)}
        </div>
        <label className="sheet-label" htmlFor="dq-hol">Holidays (one date per line, like 2026-11-08)</label>
        <textarea id="dq-hol" className="sd-text" rows={3} value={dq.holidays} onChange={(e) => setDq((x) => ({ ...x, holidays: e.target.value }))} placeholder="2026-11-08" />
      </div>
      <div className="sd-set-card">
        <h2>Dispatch queue: step deadlines</h2>
        <div className="tablewrap"><table className="st-table">
          <thead><tr><th>Step</th><th>Due by (IST)</th><th>Working days allowed</th><th>Example</th></tr></thead>
          <tbody>
            {DQ_STAGES.map(([k, title, cap, photo]) => {
              const st = dq.stages[k]; const n = Number(st.dayOffset);
              return (
                <tr key={k}>
                  <th scope="row">{L(title)}<Info label={`About ${L(title)}`}>{cap}</Info></th>
                  <td><input type="time" value={st.dueTime} onChange={(e) => setStage(k, 'dueTime', e.target.value)} aria-label={`${L(title)}: due by`} /></td>
                  <td><input type="number" min="0" step="1" value={st.dayOffset} onChange={(e) => setStage(k, 'dayOffset', e.target.value)} aria-label={`${L(title)}: working days allowed`} title="0 = the same working day (the next one if this time has already passed). 1 = the next working day." /></td>
                  <td className="muted">{n === 0 ? `By ${hm(st.dueTime)} the same working day (next one if it is later)` : `By ${hm(st.dueTime)}, ${n} working day${n === 1 ? '' : 's'} after the step starts`}</td>
                </tr>
              );
            })}
          </tbody>
        </table></div>
        {DQ_STAGES.filter((x) => x[3]).map(([k]) => { const st = dq.stages[k]; return <label key={k} className="sd-check"><input type="checkbox" checked={!!st.requirePhoto} onChange={(e) => setStage(k, 'requirePhoto', e.target.checked)} /> Require at least one photo of the manifest before {doneWord(k, L)}</label>; })}
      </div>
        </>)}
        {tab === 'messages' && (<>
      <div className="sd-set-card">
        <h2>Cancellation reasons</h2>
        <p className="cap">The quick choices when someone cancels an order. “Other” always lets them type their own.</p>
        <ReasonChips value={f.reasons} onChange={(v) => set('reasons', v)} />
      </div>
      <div className="sd-set-card">
        <h2>WhatsApp message</h2>
        <p className="cap">Sent when someone presses “Open WhatsApp”. Placeholders: {'{name}'} {'{order}'} {'{items}'} {'{amount}'} {'{balance}'}.</p>
        <div className="st-side">
          <textarea className="sd-text" rows={6} value={f.template} onChange={(e) => set('template', e.target.value)} aria-label="WhatsApp message" />
          <p className="sd-preview">{DEFAULT_TEMPLATE_PREVIEW(f.template)}</p>
        </div>
      </div>
      <div className="sd-set-card">
        <h2>Partial payments</h2>
        <label className="sd-check"><input type="checkbox" checked={f.requireScreenshot} onChange={(e) => set('requireScreenshot', e.target.checked)} /> Require a payment screenshot for Partial paid</label>
        <label className="sheet-label" htmlFor="partial-via">How is the “-C” balance order made after Partial paid?</label>
        <select id="partial-via" value={f.partialVia} onChange={(e) => set('partialVia', e.target.value)}>
          <option value="shopify">In Shopify: the team cancels the order there and creates the “-C” order</option>
          <option value="shiprocket">In Shiprocket: the website creates the “-C” order and cancels the original there</option>
        </select>
        <p className="cap">“In Shiprocket” needs <b>SHIPROCKET_PARTIAL_SYNC=live</b> on the server. It only works for COD orders that have no AWB yet, and nothing is changed in Shopify. If Shiprocket cannot do it, the team is told to do it the Shopify way.</p>
      </div>
      <div className="sd-set-card">
        <h2>Which orders enter the queue</h2>
        <p className="cap">Only Shopify orders placed on or after this date are put into the confirm queue. Older orders still show in Shopify orders. Move the date back to bring older orders in; they start at FU1.</p>
        <label className="sd-set-row"><span><b>Queue starts from</b><small>Date in IST</small></span><input type="date" value={f.startFrom} onChange={(e) => set('startFrom', e.target.value)} /></label>
        <StaleQueue />
      </div>
        </>)}
        {tab === 'names' && (<>
      <NamesCard groups={data.labelGroups} defaults={data.labelDefaults} names={f.names} setName={setName} resetAll={() => setF((x) => ({ ...x, names: {} }))} />
        </>)}
        {tab === 'shopify' && (<>
      <div className="sd-set-card">
        <h2>Live from Shopify</h2>
        <p className="cap">The server pulls new and changed orders every {shop && shop.intervalMin ? shop.intervalMin : 2} minutes. For instant arrival, add webhooks in Shopify (Dev Dashboard, your app, Webhooks) for <b>orders/create</b> and <b>orders/updated</b> pointing to:</p>
        <div className="st-copyrow"><code className="sd-code">{webhook}</code><CopyButton text={webhook} /></div>
        <p className="cap">{shop ? (shop.configured ? `Connected to ${shop.shop}. ${shop.orders} orders stored.` : 'Shopify is not connected yet. Connect it in the main Settings page of the sidebar.') : ''}</p>
      </div>
        </>)}
        {tab !== 'assign' && settingsDirty && (
          <div className="sd-savebar2" role="region" aria-label="Unsaved changes">
            <span>Unsaved changes in {dirtyNames.join(', ')}.</span><span className="grow" />
            <button type="button" className="btn ghost" disabled={busy} onClick={discard}>Discard</button>
            <button type="button" className="btn" onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save changes'}</button>
          </div>
        )}
      </div>
      {toast}
    </div>
  );
}
