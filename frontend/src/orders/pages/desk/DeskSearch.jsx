import React, { useEffect, useRef, useState } from 'react';
import { tidyName } from './deskKit.jsx';
import { useNavigate } from 'react-router-dom';
import { api } from '../../api.js';
import { useStaff } from '../../staff.jsx';
import { rolesOf } from '../../flowUi.js';
import { inr } from '../../format.js';
import { fmtPhone, OrderDrawer, StageTag, useDebounced } from './shared.jsx';

const fmtD = (s) => (s ? new Date(s).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: '2-digit', timeZone: 'Asia/Kolkata' }) : '');

// Which desk page shows an order, and who may open that page.
const CONFIRM = ['admin', 'confirmation']; const PACK = ['admin', 'packing'];
const PAGES = {
  confirm: ['confirm', CONFIRM], pending: ['pending', CONFIRM], cancelq: ['cancelq', CONFIRM], partialq: ['partialq', CONFIRM], refundq: ['refundq', CONFIRM],
  dispatch: ['dispatch', PACK], hold: ['hold', PACK], dispatched: ['more/transit', [...CONFIRM, 'packing']], cancelled: ['more/cancelled', CONFIRM],
};

// Search box beside the desk title. Finds ANY order (all dates, any stage) by order number, name, phone, email or item.
// Click a result (or press Enter for the first one) to go to the queue that holds it, filtered to that order.
// Orders in no queue (or a queue this person cannot open) show their details instead.
export default function DeskSearch() {
  const [q, setQ] = useState('');
  const qd = useDebounced(q.trim(), 300);
  const [res, setRes] = useState(null); // { rows, total }
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [openList, setOpenList] = useState(false);
  const [active, setActive] = useState(0);
  const [drawer, setDrawer] = useState(null);
  const box = useRef(null); const seq = useRef(0);

  useEffect(() => {
    if (qd.length < 2 && !/^\d+$/.test(qd)) { setRes(null); setErr(''); setBusy(false); return; }
    if (!qd) { setRes(null); return; }
    const id = ++seq.current; setBusy(true); setErr('');
    api.get('/desk/orders', { q: qd, window: 'all_time', stage: '', page: 1, limit: 8 }).then(
      (d) => { if (id !== seq.current) return; setRes({ rows: d.rows || [], total: d.total || 0 }); setActive(0); setBusy(false); },
      (e) => { if (id !== seq.current) return; setErr(e.message || 'Search failed'); setRes(null); setBusy(false); }
    );
  }, [qd]);

  useEffect(() => {
    const away = (e) => { if (box.current && !box.current.contains(e.target)) setOpenList(false); };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, []);

  const navigate = useNavigate();
  const { user } = useStaff();
  const pick = (o) => {
    setOpenList(false);
    const page = PAGES[o.held ? 'hold' : o.stage];
    if (!page || !page[1].some((r) => rolesOf(user).includes(r))) { setDrawer(o.orderId); return; }
    if (box.current) box.current.querySelector('input').blur();
    setQ('');
    navigate(`/orders/shopify-desk/${page[0]}?q=${encodeURIComponent(o.orderName)}&o=${o.orderId}`);
  };
  const onKey = (e) => {
    const rows = (res && res.rows) || [];
    if (e.key === 'Escape') { setOpenList(false); e.target.blur(); }
    else if (e.key === 'ArrowDown' && rows.length) { e.preventDefault(); setActive((a) => Math.min(rows.length - 1, a + 1)); }
    else if (e.key === 'ArrowUp' && rows.length) { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
    else if (e.key === 'Enter' && rows[active]) { e.preventDefault(); pick(rows[active]); }
  };
  const showList = openList && q.trim().length > 0;

  return (
    <div className="sd-search" ref={box}>
      <input
        type="search" value={q} placeholder="Search any order — number, name, phone, email, item"
        onChange={(e) => { setQ(e.target.value); setOpenList(true); }} onFocus={() => setOpenList(true)} onKeyDown={onKey}
        aria-label="Search any order" aria-expanded={showList} autoComplete="off"
      />
      {showList && (
        <div className="sd-search-pop" role="listbox">
          {busy && !res && <div className="sd-search-note">Searching…</div>}
          {err && <div className="sd-search-note err">{err}</div>}
          {!busy && !err && res && res.rows.length === 0 && <div className="sd-search-note">No order found for “{qd}”.</div>}
          {res && res.rows.map((o, i) => (
            <button type="button" key={o.orderId} role="option" aria-selected={i === active} className={`sd-search-row ${i === active ? 'on' : ''}`} onMouseEnter={() => setActive(i)} onClick={() => pick(o)}>
              <span className="sr-main"><b>{o.orderName}</b> <span className="muted">{fmtD(o.createdAt)}</span></span>
              <span className="sr-cust">{tidyName(o.name) || '—'}{o.phone ? <span className="muted"> · {fmtPhone(o.phone)}</span> : null}</span>
              <span className="sr-end"><span className="sr-amt">{inr(o.total)}</span><StageTag stage={o.stage}>{o.status}</StageTag></span>
            </button>
          ))}
          {res && res.total > res.rows.length && <div className="sd-search-note">Showing {res.rows.length} of {res.total}. Type more to narrow it down.</div>}
        </div>
      )}
      {drawer && <OrderDrawer orderId={drawer} onClose={() => setDrawer(null)} />}
    </div>
  );
}
