import React, { useState } from 'react';
import { api, useApi } from '../api.js';
import { Loading } from '../components.jsx';
import { fmtWhen, useAutoRefresh } from '../flowUi.js';
import { int } from '../format.js';

const TYPES = [
  ['transfer', 'Moved from warehouse to office'],
  ['transfer_back', 'Moved from office to warehouse'],
  ['correct_warehouse', 'Correct the warehouse count (+ or −)'],
  ['correct_office', 'Correct the office count (+ or −)'],
];
const NEW_TYPES = [
  ['received_warehouse', 'New stock received at warehouse'],
  ['received_office', 'New stock received at office'],
];
const ALL_TYPES = [...NEW_TYPES, ...TYPES];

function downloadLow(rows, lowBelow) {
  const csv = [['Item', 'Warehouse', 'Office', 'Total', `Short of ${lowBelow}`], ...rows.map((r) => [r.name, r.warehouse, r.office, r.total, lowBelow - r.total])].map((r) => r.join(',')).join('\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  const a = document.createElement('a'); a.href = url; a.download = 'reorder-list.csv'; a.click(); URL.revokeObjectURL(url);
}

// First use: the physical count. Filled with the stock sheet of 26/12; check every number before starting.
function Opening({ items, admin, onStart }) {
  const [v, setV] = useState(() => Object.fromEntries(items.map((i) => [i.key, { ...i.suggested }])));
  const [busy, setBusy] = useState(false);
  if (!admin) return <div className="card inv-card">The stock count has not been started yet. Ask an admin to start it.</div>;
  const set = (key, place, value) => setV((s) => ({ ...s, [key]: { ...s[key], [place]: value } }));
  const start = async () => {
    if (!window.confirm('Start the stock count with these numbers? Only orders fulfilled in Shopify AFTER this moment will be deducted.')) return;
    setBusy(true); try { await onStart(v); } finally { setBusy(false); }
  };
  return (
    <section className="card inv-card">
      <div className="inv-head"><h2>Opening stock</h2><span className="muted">Filled from the 26/12 sheet. Check each number.</span></div>
      <div className="tablewrap"><table className="sd-table">
        <thead><tr><th>Item</th><th className="num">Warehouse</th><th className="num">Office</th><th className="num">Total</th></tr></thead>
        <tbody>{items.map((i) => (
          <tr key={i.key}><td><b>{i.name}</b></td>
            {['warehouse', 'office'].map((p) => <td key={p} className="num"><input className="inv-num" type="number" min="0" value={v[i.key][p]} onChange={(e) => set(i.key, p, e.target.value)} aria-label={`${i.name} ${p}`} /></td>)}
            <td className="num">{int(Number(v[i.key].warehouse) + Number(v[i.key].office))}</td></tr>))}</tbody>
      </table></div>
      <button className="btn big good" disabled={busy} onClick={start}>{busy ? 'Saving…' : 'Start the stock count'}</button>
    </section>
  );
}

// One form for several items: type a quantity against each item that moved.
function StockForm({ title, types, items, onSave, onClose }) {
  const [type, setType] = useState(types[0][0]);
  const [qty, setQty] = useState({});
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const lines = Object.entries(qty).filter(([, q]) => q !== '' && Number(q) !== 0).map(([key, q]) => ({ key, qty: q }));
  const save = async () => { setBusy(true); try { if (await onSave({ type, note, lines })) onClose(); } finally { setBusy(false); } };
  return (
    <>
      <div className="drawer-bg" onClick={onClose} />
      <aside className="drawer" role="dialog" aria-label={title}>
        <div className="inv-head"><h2>{title}</h2><button className="btn ghost" onClick={onClose}>Close</button></div>
        {types.length > 0 && <div className="filters"><select value={type} onChange={(e) => setType(e.target.value)} aria-label="What happened">{types.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>}
        <table className="sd-table"><thead><tr><th>Item</th><th className="num">Quantity</th></tr></thead>
          <tbody>{items.map((i) => <tr key={i.key}><td><b>{i.name}</b></td><td className="num"><input className="inv-num" type="number" value={qty[i.key] ?? ''} onChange={(e) => setQty({ ...qty, [i.key]: e.target.value })} aria-label={`${i.name} quantity`} /></td></tr>)}</tbody></table>
        <div className="filters"><input type="text" placeholder={type.startsWith('correct') ? 'Reason (required)' : 'Note (optional)'} value={note} onChange={(e) => setNote(e.target.value)} aria-label="Note" /></div>
        <button className="btn big good" disabled={busy || !lines.length} onClick={save}>{busy ? 'Saving…' : 'Save'}</button>
      </aside>
    </>
  );
}

// Free items need their own physical count once; deductions start from that moment.
function FreeOpening({ rows, onSave }) {
  const [v, setV] = useState({});
  const set = (key, place, value) => setV((s) => ({ ...s, [key]: { warehouse: '', office: '', ...s[key], [place]: value } }));
  const ready = Object.fromEntries(Object.entries(v).filter(([, o]) => o.warehouse !== '' && o.office !== ''));
  return (
    <div>
      <p>Count these now to start tracking their stock.</p>
      {rows.map((r) => <div className="filters" key={r.key}><b>{r.name}</b>
        {['warehouse', 'office'].map((p) => <input key={p} className="inv-num" type="number" min="0" placeholder={p} value={v[r.key]?.[p] ?? ''} onChange={(e) => set(r.key, p, e.target.value)} aria-label={`${r.name} ${p}`} />)}</div>)}
      <button className="btn good" disabled={!Object.keys(ready).length} onClick={() => onSave(ready)}>Save opening stock</button>
    </div>
  );
}

const Dot = ({ row }) => (row.red > 0 ? <span title={`${row.red} not in transit`}>🔴 </span> : row.green > 0 ? <span title="All in transit">🟢 </span> : null);
const num = (v) => (v === null || v === undefined ? '—' : int(v));

function StockTable({ title, rows }) {
  return (
    <section className="card inv-card">
      <div className="inv-head"><h2>{title}</h2><span className="muted">🔴 AWB created, not in transit · 🟢 in transit</span></div>
      <div className="tablewrap"><table className="sd-table">
        <thead><tr><th>Item</th><th className="num">Warehouse</th><th className="num">Office</th><th className="num">Total</th><th className="num">Today's orders</th><th className="num">Waiting to ship</th><th className="num">Left after shipping</th><th className="num">Sent</th><th className="num">🔴</th><th className="num">🟢</th><th className="num">Expected RTO</th><th className="num">RTO received</th></tr></thead>
        <tbody>{rows.map((r) => (
          <tr key={r.key}><td><Dot row={r} /><b>{r.name}</b>{r.low && <span className="cs-tag bad">Reorder</span>}</td>
            <td className="num">{num(r.warehouse)}</td>
            <td className="num">{num(r.office)}{r.office < 0 && <div className="inv-bad">Record the transfer from warehouse</div>}</td>
            <td className="num"><b>{num(r.total)}</b></td><td className="num">{int(r.today)}</td><td className="num">{int(r.waiting)}</td><td className="num">{num(r.left)}</td>
            <td className="num">{int(r.dispatched)}</td><td className="num">{int(r.red)}</td><td className="num">{int(r.green)}</td><td className="num">{int(r.expected)}</td><td className="num">{int(r.returned)}</td></tr>))}</tbody>
      </table></div>
    </section>
  );
}

export default function StockCount({ admin, canMove, show }) {
  const rep = useApi('/desk/stock');
  const [form, setForm] = useState(null); // 'new' | 'update'
  useAutoRefresh(() => rep.reload(), 60);
  const d = rep.data;
  const post = async (path, body, done) => {
    try { await api.post(path, body); show(done); rep.reload(); return true; }
    catch (e) { show(e.message, 'err'); return false; }
  };
  return (
    <Loading error={rep.error} loading={rep.loading && !d}>
      {d && !d.started && <Opening items={d.items} admin={admin} onStart={(opening) => post('/desk/stock/start', { opening }, 'Stock count started.')} />}
      {d && d.started && (
        <>
          {(canMove || admin) && (
            <div className="filters" style={{ justifyContent: 'flex-end', margin: '10px 28px' }}>
              <button className="btn ghost" onClick={() => setForm('new')}>+ New Inventory</button>
              <button className="btn good" onClick={() => setForm('update')}>+ Inventory Update</button>
            </div>)}
          {form && <StockForm title={form === 'new' ? 'New Inventory Form' : 'Inventory Update Form'} types={form === 'new' ? NEW_TYPES : TYPES}
            items={d.items.filter((i) => d.rows.find((r) => r.key === i.key)?.counted)} onClose={() => setForm(null)} onSave={(body) => post('/desk/stock/move', body, 'Saved.')} />}
          <p className="muted">From Shopify · counting since {fmtWhen(d.startedAt)} · {int(d.todayOrders)} orders received today · {int(d.dispatchedOrders)} orders sent since the count started{d.unsure > 0 ? ` · ${int(d.unsure)} older orders are tagged as sent but have no fulfilment, check these by hand` : ''}</p>
          {!d.ready && <p className="inv-bad">Still reading recent orders from Shopify. Refresh in a few minutes before using these numbers.</p>}

          <section className="card inv-card">
            <div className="inv-head"><h2>Reorder list: total below {d.lowBelow}</h2><span className="muted">{d.low.length} items</span>
              {d.low.length > 0 && <button className="btn ghost" onClick={() => downloadLow(d.low, d.lowBelow)}>Download list</button>}</div>
            {d.low.length === 0 ? <p>Every item has {d.lowBelow} or more.</p> : (
              <div className="tablewrap"><table className="sd-table">
                <thead><tr><th>Item</th><th className="num">Total left</th><th className="num">Short of {d.lowBelow}</th></tr></thead>
                <tbody>{d.low.map((r) => <tr key={r.key}><td><b>{r.name}</b></td><td className="num"><span className="inv-bad">{int(r.total)}</span></td><td className="num">{int(d.lowBelow - r.total)}</td></tr>)}</tbody>
              </table></div>)}
          </section>

          <StockTable title="Stock now" rows={d.rows.filter((r) => !r.free)} />
          {d.notTracked.length > 0 && <p className="muted">Sent but not in these lists: {d.notTracked.slice(0, 5).map((x) => `${x.title} (${x.qty})`).join(', ')}</p>}
          <StockTable title="Free items" rows={d.rows.filter((r) => r.free)} />
          {(canMove || admin) && d.rows.some((r) => r.free && !r.counted) && (
            <section className="card inv-card"><FreeOpening rows={d.rows.filter((r) => r.free && !r.counted)} onSave={(opening) => post('/desk/stock/opening', { opening }, 'Opening stock saved.')} /></section>)}

          {d.notInTransit.length > 0 && (
            <section className="card inv-card">
              <div className="inv-head"><h2>🔴 Not in transit</h2><span className="muted">{d.notInTransit.length} orders · {d.stuck} over {d.stuckHours} hours{d.alertsOn ? ' · daily Slack alert is on' : ' · daily Slack alert is not set up'}</span></div>
              <div className="tablewrap"><table className="sd-table">
                <thead><tr><th>Order</th><th>Items</th><th className="num">Hours</th><th>Why</th></tr></thead>
                <tbody>{d.notInTransit.slice(0, 200).map((n) => <tr key={n.name}><td>🔴 <b>{n.name}</b></td><td>{n.items}</td><td className="num">{n.stuck ? <span className="inv-bad">{int(n.hours)} (over {d.stuckHours}h)</span> : int(n.hours)}</td><td>{n.why}</td></tr>)}</tbody>
              </table></div>
            </section>)}

          {d.expectedOrders.length > 0 && (
            <section className="card inv-card">
              <div className="inv-head"><h2>Expected RTO</h2><span className="muted">Not in stock until tagged RTO delivered</span></div>
              <div className="tablewrap"><table className="sd-table">
                <thead><tr><th>Order</th><th>Why</th><th>Items</th></tr></thead>
                <tbody>{d.expectedOrders.map((o) => <tr key={o.name}><td><b>{o.name}</b></td><td>{o.why}</td><td>{o.items}</td></tr>)}</tbody>
              </table></div>
            </section>)}

          {d.tags.length > 0 && (
            <section className="card inv-card">
              <div className="inv-head"><h2>Shopify status tags</h2><span className="muted">How each tag is read</span></div>
              <div className="tablewrap"><table className="sd-table">
                <thead><tr><th>Tag</th><th className="num">Orders</th><th>Read as</th></tr></thead>
                <tbody>{d.tags.map((t) => <tr key={t.tag}><td>{t.tag}</td><td className="num">{int(t.orders)}</td><td>{({ sent: 'Sent', rto_coming: 'Expected RTO', rto_back: 'Back in stock' })[t.read] || 'Not used'}</td></tr>)}</tbody>
              </table></div>
            </section>)}

          {d.moves.length > 0 && (
            <section className="card inv-card">
              <div className="inv-head"><h2>Recent movements</h2></div>
              <div className="tablewrap"><table className="sd-table">
                <thead><tr><th>When</th><th>Who</th><th>What</th><th>Item</th><th className="num">Qty</th><th>Note</th></tr></thead>
                <tbody>{d.moves.map((m, i) => <tr key={i}><td>{fmtWhen(m.at)}</td><td>{m.by}</td><td>{(ALL_TYPES.find((t) => t[0] === m.type) || [])[1]}</td><td>{(d.items.find((x) => x.key === m.key) || {}).name}</td><td className="num">{int(m.qty)}</td><td>{m.note}</td></tr>)}</tbody>
              </table></div>
            </section>)}
        </>)}
    </Loading>
  );
}
