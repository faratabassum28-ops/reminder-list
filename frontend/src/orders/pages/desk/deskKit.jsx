import React, { useEffect, useRef, useState } from 'react';

// Small display-only pieces for the desk redesign. Nothing here calls the server or changes how a button works:
// every action still goes through the same handlers, sheets and endpoints as before.

// ---------------------------------------------------------------- ⋯ menu
// items: [{ key, label, hint?, onClick?, href?, external?, danger? }]. Falsy items are skipped; with nothing left the button is not drawn.
// The list opens with fixed positioning, so a card or a scrolling column can never clip it.
export function MoreMenu({ items, label = 'More actions', className = '' }) {
  const list = (items || []).filter(Boolean);
  const [pos, setPos] = useState(null);
  const btn = useRef(null);
  useEffect(() => {
    if (!pos) return undefined;
    const close = () => setPos(null);
    const away = (e) => { if (!(e.target.closest && e.target.closest('.mm-pop, .mm-btn'))) close(); };
    const esc = (e) => { if (e.key === 'Escape') close(); };
    document.addEventListener('mousedown', away); document.addEventListener('touchstart', away); document.addEventListener('keydown', esc);
    window.addEventListener('scroll', close, true); window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('mousedown', away); document.removeEventListener('touchstart', away); document.removeEventListener('keydown', esc);
      window.removeEventListener('scroll', close, true); window.removeEventListener('resize', close);
    };
  }, [pos]);
  if (!list.length) return null;
  const toggle = () => {
    if (pos) { setPos(null); return; }
    const r = btn.current.getBoundingClientRect(); const w = 220;
    const left = Math.min(window.innerWidth - w - 8, Math.max(8, r.right - w));
    const up = r.bottom + 56 + list.length * 40 > window.innerHeight && r.top > window.innerHeight / 2;
    setPos(up ? { left, bottom: window.innerHeight - r.top + 4 } : { left, top: r.bottom + 4 });
  };
  const run = (it) => () => { setPos(null); if (it.onClick) it.onClick(); };
  return (
    <>
      <button ref={btn} type="button" className={`mm-btn ${className}`} aria-label={label} title={label} aria-haspopup="menu" aria-expanded={!!pos} onClick={toggle}>
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><circle cx="3" cy="8" r="1.5" fill="currentColor" /><circle cx="8" cy="8" r="1.5" fill="currentColor" /><circle cx="13" cy="8" r="1.5" fill="currentColor" /></svg>
      </button>
      {pos && (
        <div className="mm-pop" role="menu" style={pos}>
          {list.map((it) => (it.href
            ? <a key={it.key} role="menuitem" className={`mm-item ${it.danger ? 'danger' : ''}`} href={it.href} target={it.external ? '_blank' : undefined} rel={it.external ? 'noopener noreferrer' : undefined} onClick={run(it)}><span>{it.label}</span>{it.hint && <small>{it.hint}</small>}</a>
            : <button key={it.key} type="button" role="menuitem" className={`mm-item ${it.danger ? 'danger' : ''}`} disabled={it.disabled} onClick={run(it)}><span>{it.label}</span>{it.hint && <small>{it.hint}</small>}</button>))}
        </div>
      )}
    </>
  );
}

// ---------------------------------------------------------------- people
// "BIJAY ." -> "BIJAY": a stray full stop at the end of a name is data noise.
export const tidyName = (n) => String(n == null ? '' : n).replace(/[\s.]+$/, '').trim();
export const firstName = (name) => String(name || '').trim().split(/\s+/)[0] || '';
export const initials = (name) => String(name || '?').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';

// Two people with the same name (an old and a new login) get a short tag so the dropdown can tell them apart.
// The team list has no email yet, so the end of the login id is used; an `email` on the person is preferred when the server sends one.
export const personLabel = (p, all) => {
  if (!p) return '';
  const same = (all || []).filter((x) => x.name === p.name).length > 1;
  if (!same) return p.name;
  return `${p.name} (${p.email || `…${String(p.id).slice(-4)}`})`;
};

export function Avatar({ name, title, mine = false, none = false, size = 24 }) {
  return <span className={`av ${mine ? 'mine' : ''} ${none ? 'none' : ''}`} style={{ width: size, height: size, fontSize: Math.round(size * 0.42) }} title={title || name}>{none ? '+' : initials(name)}</span>;
}

// The people who currently hold orders in a column, as small avatars (the same names the Workload line used to spell out).
export function Avatars({ items }) {
  if (!items || !items.length) return null;
  const m = new Map();
  for (const o of items) { if (o.assignee) m.set(o.assignee.name, (m.get(o.assignee.name) || 0) + 1); }
  const un = items.filter((o) => !o.assignee).length;
  if (!m.size && !un) return null;
  return (
    <span className="avs" aria-label="Who is working this column">
      {[...m].map(([name, n]) => <Avatar key={name} name={name} title={`${name} · ${n} ${n === 1 ? 'order' : 'orders'}`} />)}
      {un > 0 && m.size > 0 && <span className="av none un" title={`${un} not given to anyone`}>{un}</span>}
    </span>
  );
}

// Initials that open the same dropdown as before: an admin picks a person (or takes it back), a team member takes an order nobody holds.
export function AssigneeChip({ o, mode, isAdmin, me, people, onAssign }) {
  if (!mode || mode === 'off') return null;
  const mine = o.assignee && String(o.assignee.id) === String(me);
  if (isAdmin) {
    const title = o.assignee ? `${o.assignee.name}${o.assignee.auto ? ' (assigned automatically)' : ' (assigned by an admin)'}` : 'Nobody has this order yet';
    return (
      <label className={`as-chip ${o.assignee ? (o.assignee.auto ? 'auto' : 'manual') : 'none'}`} title={title}>
        <Avatar name={o.assignee ? o.assignee.name : ''} none={!o.assignee} mine={false} title={title} />
        <span className="as-name">{o.assignee ? firstName(o.assignee.name) : 'Assign'}</span>
        <span className="as-caret" aria-hidden="true">▾</span>
        <select value={o.assignee ? o.assignee.id : ''} onChange={(e) => onAssign(o.orderId, e.target.value)} aria-label={`Assigned to, order ${o.orderName}`}>
          <option value="">{o.assignee ? 'Unassign' : 'Assign to…'}</option>
          {o.assignee && !people.some((p) => p.id === o.assignee.id) && <option value={o.assignee.id}>{o.assignee.name}</option>}
          {people.map((p) => <option key={p.id} value={p.id}>{personLabel(p, people)}</option>)}
        </select>
      </label>
    );
  }
  if (o.assignee) return <span className="as-chip static"><Avatar name={o.assignee.name} mine={mine} title={mine ? 'Yours' : o.assignee.name} /><span className="as-name">{mine ? 'You' : firstName(o.assignee.name)}</span></span>;
  return <button type="button" className="as-chip take" title="Take this order" onClick={() => onAssign(o.orderId, 'me')}><Avatar none title="Take this order" /><span className="as-take">Take</span></button>;
}

// ---------------------------------------------------------------- text helpers
// "Virgo Zodiac Bracelet ×1, Free Selenite Plate ×1" -> { main: "Virgo Zodiac Bracelet ×1", extra: 1 }. The full list stays in the order panel.
export function itemsShort(text) {
  const s = String(text || '').trim();
  if (!s) return { main: '', extra: 0, full: '' };
  const parts = (s.match(/.+?×\d+(?=,\s|$)/g) || [s]).map((x) => x.replace(/^,\s*/, '').trim()).filter(Boolean);
  const main = parts.find((x) => !/^(free|gift|bonus)\b/i.test(x)) || parts[0];
  return { main, extra: Math.max(0, parts.length - 1), full: s };
}

// A small round "i": the explanation sits behind it, so the page keeps its space for the work. Click (or tap) to open, click elsewhere or press Esc to close.
export function Info({ children, label = 'More information', align }) {
  const [open, setOpen] = useState(false);
  const [flip, setFlip] = useState(align === 'right'); // true = the popup opens toward the left
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const off = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    const esc = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', off); document.addEventListener('touchstart', off); document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', off); document.removeEventListener('touchstart', off); document.removeEventListener('keydown', esc); };
  }, [open]);
  // Open on whichever side has room, so the popup can never run off the edge of the screen (the last column's "i" used to push it out).
  const toggle = () => {
    if (!open && ref.current) {
      const r = ref.current.getBoundingClientRect();
      const w = Math.min(340, window.innerWidth * 0.78);
      const rightFits = r.left - 6 + w <= window.innerWidth - 8;
      const leftFits = r.right + 6 - w >= 8;
      setFlip(align === 'right' ? (leftFits || !rightFits) : (!rightFits && leftFits));
    }
    setOpen((o) => !o);
  };
  return (
    <span className="info" ref={ref}>
      <button type="button" className="info-btn" aria-label={label} title={label} aria-expanded={open} onClick={toggle}>i</button>
      {open && <span className={`info-pop ${flip ? 'right' : ''}`} role="note">{children}</span>}
    </span>
  );
}


// Grey placeholder rows while a page loads (instead of a bare "Loading…" with dashes in every chip).
export function SkeletonRows({ n = 5, cards = false }) {
  return (
    <div className={cards ? 'sk-cards' : 'sk-rows'} aria-busy="true" aria-label="Loading">
      {Array.from({ length: n }, (_, i) => <div key={i} className="sk-block"><i /><i /><i /></div>)}
    </div>
  );
}
