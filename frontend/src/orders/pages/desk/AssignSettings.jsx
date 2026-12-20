import React, { useEffect, useState } from 'react';
import { api, useApi } from '../../api.js';
import { useToast } from '../../deskUi.jsx';
import { hasRole, isAdmin, rolesOf } from '../../flowUi.js';
import { notifyDesk, useLabels } from './shared.jsx';
import { Avatar, MoreMenu, personLabel } from './deskKit.jsx';

// Settings, Team assignment: for every column of the queues choose Off / Manual / Auto, who is on it and each person's share.
const GROUPS = [
  { title: 'Confirm queue', kind: 'confirmation', slots: [['confirm1', 'fu1'], ['confirm2', 'fu2'], ['confirm3', 'fu3']] },
  { title: 'Pending orders', kind: 'confirmation', slots: [['pending1', 'day1'], ['pending2', 'day2'], ['pending3', 'day3']] },
  { title: 'Dispatch queue', kind: 'packing', slots: [['slip', 'stepSlip'], ['manifest', 'stepManifest'], ['packed', 'stepPacked'], ['handover', 'stepHandover']] },
  { title: 'On hold', kind: 'packing', slots: [['hold', null, 'On hold']] },
  { title: 'Cancel queue', kind: 'confirmation', slots: [['cancelq', null, 'Waiting for a decision']] },
  { title: 'Partial-pay queue', kind: 'confirmation', slots: [['partialq', null, 'Follow-ups']] },
  { title: 'Refund queue', kind: 'confirmation', slots: [['refund1', null, 'Step 1 · Process refund'], ['refund2', null, 'Step 2 · Inform the customer']] },
];
const MODES = [['off', 'No assigning', 'Everyone sees every order.'], ['manual', 'Admin assigns', 'An admin gives each order to a person, or a person takes it.'], ['auto', 'Auto-share', 'Orders are shared out equally by themselves. Use Advanced to change the shares.']];
const ratioText = (members, name) => {
  const on = members.filter((m) => m.on); const total = on.reduce((n, m) => n + Number(m.weight || 0), 0);
  if (!on.length || !total) return '';
  return on.map((m) => `${name(m.id)} ${Math.round((m.weight / total) * 100)}%`).join(' · ');
};

export default function AssignSettings({ onDirty }) {
  const { L } = useLabels();
  const { data, reload } = useApi('/desk/assign/config');
  const [cfg, setCfg] = useState(null); const [busy, setBusy] = useState(false); const [toast, show] = useToast();
  const [everyone, setEveryone] = useState(false);
  useEffect(() => { if (data) setCfg(JSON.parse(JSON.stringify(data.config))); }, [data]);
  const dirty = !!(cfg && data) && JSON.stringify(cfg) !== JSON.stringify(data.config);
  useEffect(() => { if (onDirty) onDirty(dirty); }, [dirty]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!cfg) return <div className="sd-set-card"><h2>Team assignment</h2><p className="cap">Loading…</p></div>;
  const team = data.team; const nameOf = (id) => (team.find((p) => p.id === id) || {}).name || 'Removed person';
  const setSlot = (k, patch) => setCfg((c) => ({ ...c, slots: { ...c.slots, [k]: { ...c.slots[k], ...patch } } }));
  const eligible = (p, kind) => isAdmin(p) || hasRole(p, kind);
  const memberOf = (k, id) => cfg.slots[k].members.find((m) => m.id === id);
  const toggle = (k, id) => { const cur = cfg.slots[k].members; setSlot(k, { members: cur.some((m) => m.id === id) ? cur.filter((m) => m.id !== id) : [...cur, { id, weight: 1, on: true }] }); };
  const setShare = (k, id, v) => {
    const cur = cfg.slots[k].members;
    if (v === '') { setSlot(k, { members: cur.filter((m) => m.id !== id) }); return; } // blank = not in this column
    setSlot(k, { members: cur.some((m) => m.id === id) ? cur.map((m) => (m.id === id ? { ...m, weight: v } : m)) : [...cur, { id, weight: v, on: true }] });
  };
  // "Present" is one tick per person: it sets Present in every column the person is in (the same saved flag as before, with fewer clicks).
  const setPresent = (id, on) => setCfg((c) => ({ ...c, slots: Object.fromEntries(Object.entries(c.slots).map(([k, sl]) => [k, { ...sl, members: sl.members.map((m) => (m.id === id ? { ...m, on } : m)) }])) }));
  const copyTo = (group, from) => setCfg((c) => { const src = c.slots[from]; const slots = { ...c.slots }; group.slots.forEach(([k]) => { slots[k] = { mode: src.mode, members: src.members.map((m) => ({ ...m })) }; }); return { ...c, slots }; });
  // Quick setup: one mode and one set of people for every column of a queue, in a click or two.
  const groupMode = (g) => { const ms = new Set(g.slots.map(([k]) => cfg.slots[k].mode)); return ms.size === 1 ? [...ms][0] : ''; };
  const setGroupMode = (g, mode) => setCfg((c) => { const slots = { ...c.slots }; g.slots.forEach(([k]) => { slots[k] = { ...slots[k], mode }; }); return { ...c, slots }; });
  const inWholeGroup = (g, id) => g.slots.every(([k]) => memberOf(k, id));
  const toggleGroup = (g, id) => setCfg((c) => {
    const slots = { ...c.slots }; const has = g.slots.every(([k]) => c.slots[k].members.some((m) => m.id === id));
    g.slots.forEach(([k]) => { const cur = c.slots[k].members; slots[k] = { ...c.slots[k], members: has ? cur.filter((m) => m.id !== id) : cur.some((m) => m.id === id) ? cur : [...cur, { id, weight: 1, on: true }] }; });
    return { ...c, slots };
  });
  const setGroupPeople = (g, ids) => setCfg((c) => {
    const slots = { ...c.slots };
    g.slots.forEach(([k]) => { const cur = c.slots[k].members; slots[k] = { ...c.slots[k], members: ids.map((id) => cur.find((m) => m.id === id) || { id, weight: 1, on: true }) }; });
    return { ...c, slots };
  });
  const payload = () => ({ visibility: cfg.visibility, keepSamePerson: cfg.keepSamePerson, slots: Object.fromEntries(Object.entries(cfg.slots).map(([k, sl]) => [k, { mode: sl.mode, members: sl.members.map((m) => ({ id: m.id, weight: Number(m.weight), on: m.on })) }])) });
  const save = async () => {
    setBusy(true);
    try { await api.put('/desk/assign/config', payload()); notifyDesk(); reload(); show('Team assignment saved. Open orders were shared out following the new rules.'); }
    catch (e) { show(e.message, 'err'); } finally { setBusy(false); }
  };
  const reshare = async (slot) => {
    setBusy(true);
    try { await api.put('/desk/assign/config', payload()); const r = await api.post('/desk/assign/rebalance', { slot }); notifyDesk(); reload(); show(r.moved ? `${r.moved} order${r.moved === 1 ? '' : 's'} moved to even out the work.` : 'Already even. Nothing moved.'); }
    catch (e) { show(e.message, 'err'); } finally { setBusy(false); }
  };
  const cols = GROUPS.flatMap((g) => g.slots.map(([k, labelKey, plain], i) => ({ k, g, title: labelKey ? L(labelKey) : plain, first: i === 0 })));
  const inAny = (id) => cols.some((c) => memberOf(c.k, id));
  const anyone = team.filter((p) => GROUPS.some((g) => eligible(p, g.kind)));
  const working = anyone.filter((p) => inAny(p.id));
  const rows = everyone ? anyone : working;
  const hidden = anyone.length - working.length;
  const openOf = (k) => { const l = data.load[k] || {}; return (l.none || 0) + Object.entries(l).filter(([x]) => x !== 'none').reduce((n, [, v]) => n + v, 0); };
  const splitOf = (k) => { const sl = cfg.slots[k]; if (sl.mode !== 'auto') return ''; const on = sl.members.filter((m) => m.on); const t = on.reduce((n, m) => n + Number(m.weight || 0), 0); return t ? on.map((m) => Math.round((m.weight / t) * 100)).join('/') : ''; };
  return (
    <div className="asg-wrap">
      <div className="asg-opts">
        <label className="sd-set-row"><span><b>What team members see</b><small>Admins always see everything.</small></span>
          <select value={cfg.visibility} onChange={(e) => setCfg({ ...cfg, visibility: e.target.value })}><option value="all">All orders (their own are marked)</option><option value="own">Only their own orders and the unassigned ones</option></select></label>
        <label className="sd-check"><input type="checkbox" checked={cfg.keepSamePerson} onChange={(e) => setCfg({ ...cfg, keepSamePerson: e.target.checked })} /> When an order moves to the next column, keep it with the same person if they are on that column too</label>
      </div>
      <div className="asg-quick">
        <h3>1. Who is working today?</h3>
        <p className="cap">Tap to mark someone away. Away people get no new orders (auto-share skips them).</p>
        <div className="asg-chips">
          {working.length === 0 && <span className="muted">Nobody is on a queue yet. Do step 2 first.</span>}
          {working.map((p) => { const mine = cols.filter((c) => memberOf(c.k, p.id)); const here = mine.length > 0 && mine.every((c) => memberOf(c.k, p.id).on); return <button type="button" key={p.id} className={`asg-chip ${here ? 'on' : ''}`} aria-pressed={here} onClick={() => setPresent(p.id, !here)}>{here ? '✓ ' : ''}{personLabel(p, team)}{here ? '' : ' · away'}</button>; })}
        </div>
      </div>
      <div className="asg-quick">
        <h3>2. Who handles each queue?</h3>
        <p className="cap">For each queue, choose how orders are given out and tap the people who work on it.</p>
        {GROUPS.map((g) => {
          const pool = team.filter((p) => eligible(p, g.kind)); const multi = g.slots.length > 1;
          return (
            <div key={g.title} className="asg-group">
              {multi && <h4 className="asg-gt">{g.title} <small>· each step is set separately</small></h4>}
              {g.slots.map(([k, labelKey, plain]) => {
                const sl = cfg.slots[k]; const label = multi ? (labelKey ? L(labelKey) : plain) : g.title;
                return (
                  <div key={k} className="asg-qrow">
                    <span className="qn"><b>{label}</b><small>{(MODES.find((m) => m[0] === sl.mode) || [])[2]}</small></span>
                    <select className={`mode m-${sl.mode}`} value={sl.mode} onChange={(e) => setSlot(k, { mode: e.target.value })} aria-label={`${label}: assignment mode`}>{MODES.map(([m, lb]) => <option key={m} value={m}>{lb}</option>)}</select>
                    <div className="asg-chips">
                      {sl.mode === 'off' ? <span className="muted">Everyone sees these orders.</span> : pool.map((p) => { const on = !!memberOf(k, p.id); return <button type="button" key={p.id} className={`asg-chip ${on ? 'on' : ''}`} aria-pressed={on} onClick={() => toggle(k, p.id)}>{on ? '✓ ' : ''}{personLabel(p, team)}</button>; })}
                    </div>
                    <span className="asg-qact">
                      <button type="button" className="asg-link" onClick={() => setSlot(k, { members: pool.map((p) => ({ id: p.id, weight: 1, on: true })) })}>Everyone</button>
                      <button type="button" className="asg-link" onClick={() => setSlot(k, { members: [] })}>Clear</button>
                      {multi && <button type="button" className="asg-link" onClick={() => copyTo(g, k)}>Copy to all steps</button>}
                    </span>
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
      <details className="asg-adv">
        <summary>Advanced: set each column and each person's share separately</summary>
      <p className="cap">Each column can be <b>Off</b> (everyone sees everything), <b>Manual</b> (an admin gives orders to people) or <b>Auto</b> (shared out by themselves). In Auto, type each person's <b>share</b>: with shares 2 and 1 the first person gets twice as many orders. A blank cell means the person is not in that column. Untick <b>Present</b> for the day and their open orders move to the others.</p>
      <div className="asg-grid-wrap">
        <table className="asg-grid">
          <colgroup><col className="c-who" /><col className="c-pres" />{cols.map((c) => <col key={c.k} className="c-slot" />)}</colgroup>
          <thead>
            <tr className="grp"><th rowSpan={2} className="who">Person</th><th rowSpan={2} className="pres">Present</th>{GROUPS.map((g) => <th key={g.title} colSpan={g.slots.length} className="g">{g.title}</th>)}</tr>
            <tr>{cols.map((c) => {
              const sl = cfg.slots[c.k];
              return (
                <th key={c.k} className={`slot ${c.first ? 'first' : ''}`}>
                  <span className="st">{c.title}</span>
                  <div className="asg-slotctl">
                  <select className={`mode m-${sl.mode}`} value={sl.mode} onChange={(e) => setSlot(c.k, { mode: e.target.value })} aria-label={`${c.g.title} ${c.title}: assignment mode`}>{MODES.map(([m, label, tip]) => <option key={m} value={m} title={tip}>{label}</option>)}</select>
                  <MoreMenu label={`${c.title} actions`} items={[sl.mode === 'auto' && { key: 'again', label: 'Share out again', disabled: busy, onClick: () => reshare(c.k) }, c.g.slots.length > 1 && { key: 'copy', label: `Copy to other ${c.g.title} columns`, onClick: () => copyTo(c.g, c.k) }]} />
                  </div>
                </th>
              );
            })}</tr>
          </thead>
          <tbody>
            {rows.map((p) => {
              const mine = cols.filter((c) => memberOf(c.k, p.id));
              const allOn = mine.length > 0 && mine.every((c) => memberOf(c.k, p.id).on);
              return (
                <tr key={p.id} className={mine.length && !allOn ? 'away' : ''}>
                  <th className="who" scope="row"><div className="pn"><Avatar name={p.name} size={28} /><span>{personLabel(p, team)}{isAdmin(p) ? <em> · admin</em> : rolesOf(p).length > 1 ? <em> · both teams</em> : null}</span></div></th>
                  <td className="pres"><input type="checkbox" checked={allOn} disabled={!mine.length} onChange={(e) => setPresent(p.id, e.target.checked)} aria-label={`${p.name} is present`} /></td>
                  {cols.map((c) => {
                    const sl = cfg.slots[c.k]; const m = memberOf(c.k, p.id); const ok = eligible(p, c.g.kind);
                    const held = (data.load[c.k] || {})[p.id] || 0;
                    return (
                      <td key={c.k} className={`cell ${c.first ? 'first' : ''} ${!ok || sl.mode === 'off' ? 'off' : ''} ${m ? 'in' : ''}`}>
                        {!ok || sl.mode === 'off' ? <span aria-hidden="true">·</span>
                          : sl.mode === 'auto' ? <input type="number" min="1" max="100" step="1" value={m ? m.weight : ''} placeholder="" onChange={(e) => setShare(c.k, p.id, e.target.value)} title={m ? `Share ${m.weight}. Holds ${held} now.` : 'Not in this column. Type a share to add.'} aria-label={`${p.name}, ${c.title}: share`} />
                          : <input type="checkbox" checked={!!m} onChange={() => toggle(c.k, p.id)} title={m ? `Holds ${held} now.` : 'Not in this column'} aria-label={`${p.name} works ${c.title}`} />}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
            {rows.length === 0 && <tr><td colSpan={cols.length + 2} className="muted" style={{ padding: 14 }}>Nobody is in a column yet. Show everyone and add people.</td></tr>}
          </tbody>
          <tfoot>
            <tr><th className="who" scope="row">Open orders</th><td />{cols.map((c) => <td key={c.k} className={`cell ${c.first ? 'first' : ''}`}><b>{openOf(c.k)}</b></td>)}</tr>
            <tr className="split"><th className="who" scope="row">Split</th><td />{cols.map((c) => <td key={c.k} className={`cell ${c.first ? 'first' : ''}`}><small>{splitOf(c.k)}</small></td>)}</tr>
          </tfoot>
        </table>
      </div>
      {(hidden > 0 || everyone) && <button type="button" className="asg-showall" onClick={() => setEveryone((v) => !v)}>{everyone ? 'Show only people in a column' : `Show everyone (${anyone.length})`}</button>}
      </details>
      {dirty && (
        <div className="sd-savebar2" role="region" aria-label="Unsaved team assignment changes">
          <span>You have unsaved changes to team assignment.</span><span className="grow" />
          <button type="button" className="btn ghost" disabled={busy} onClick={() => setCfg(JSON.parse(JSON.stringify(data.config)))}>Discard</button>
          <button type="button" className="btn" onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save team assignment'}</button>
        </div>
      )}
      {toast}
    </div>
  );
}
