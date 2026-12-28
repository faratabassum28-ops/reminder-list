import React, { useState } from 'react';
import { api, useApi } from '../api.js';
import { Loading } from '../components.jsx';
import { fmtWhen, useAutoRefresh } from '../flowUi.js';
import { int } from '../format.js';

const TYPES = [
  ['transfer', 'Moved from warehouse to office'],
  ['received_warehouse', 'New stock received at warehouse'],
  ['received_office', 'New stock received at office'],
  ['correct_warehouse', 'Correct the warehouse count (+ or −)'],
  ['correct_office', 'Correct the office count (+ or −)'],
];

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

function MoveForm({ items, onSave }) {
  const [f, setF] = useState({ type: 'transfer', key: items[0].key, qty: '', note: '' });
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const save = async () => { setBusy(true); try { if (await onSave(f)) setF({ ...f, qty: '', note: '' }); } finally { setBusy(false); } };
  return (
    <section className="card inv-card">
      <div className="inv-head"><h2>Record a stock movement</h2></div>
      <div className="filters">
        <select value={f.type} onChange={set('type')} aria-label="What happened">{TYPES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        <select value={f.key} onChange={set('key')} aria-label="Item">{items.map((i) => <option key={i.key} value={i.key}>{i.name}</option>)}</select>
        <input className="inv-num" type="number" placeholder="Qty" value={f.qty} onChange={set('qty')} aria-label="Quantity" />
        <input type="text" placeholder={f.type.startsWith('correct') ? 'Reason (required)' : 'Note (optional)'} value={f.note} onChange={set('note')} aria-label="Note" />
        <button className="btn good" disabled={busy || !f.qty} onClick={save}>{busy ? 'Saving…' : 'Save'}</button>
      </div>
    </section>
  );
}

export default function StockCount({ admin, canMove, show }) {
  const rep = useApi('/desk/stock');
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

          <section className="card inv-card">
            <div className="inv-head"><h2>Stock now</h2></div>
            <div className="tablewrap"><table className="sd-table">
              <thead><tr><th>Item</th><th className="num">Warehouse</th><th className="num">Office</th><th className="num">Total</th><th className="num">Today's orders</th><th className="num">Waiting to ship</th><th className="num">Left after shipping</th><th className="num">Sent</th><th className="num">Expected RTO</th><th className="num">RTO received</th></tr></thead>
              <tbody>{d.rows.map((r) => (
                <tr key={r.key}><td><b>{r.name}</b>{r.low && <span className="cs-tag bad">Reorder</span>}</td>
                  <td className="num">{int(r.warehouse)}</td>
                  <td className="num">{int(r.office)}{r.office < 0 && <div className="inv-bad">Record the transfer from warehouse</div>}</td>
                  <td className="num"><b>{int(r.total)}</b></td><td className="num">{int(r.today)}</td><td className="num">{int(r.waiting)}</td><td className="num">{int(r.free)}</td>
                  <td className="num">{int(r.dispatched)}</td><td className="num">{int(r.expected)}</td><td className="num">{int(r.returned)}</td></tr>))}</tbody>
            </table></div>
            {d.notTracked.length > 0 && <p className="muted">Sent but not in this list: {d.notTracked.slice(0, 5).map((x) => `${x.title} (${x.qty})`).join(', ')}</p>}
          </section>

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

          {(canMove || admin) && <MoveForm items={d.items} onSave={(body) => post('/desk/stock/move', body, 'Saved.')} />}

          {d.moves.length > 0 && (
            <section className="card inv-card">
              <div className="inv-head"><h2>Recent movements</h2></div>
              <div className="tablewrap"><table className="sd-table">
                <thead><tr><th>When</th><th>Who</th><th>What</th><th>Item</th><th className="num">Qty</th><th>Note</th></tr></thead>
                <tbody>{d.moves.map((m, i) => <tr key={i}><td>{fmtWhen(m.at)}</td><td>{m.by}</td><td>{(TYPES.find((t) => t[0] === m.type) || [])[1]}</td><td>{(d.items.find((x) => x.key === m.key) || {}).name}</td><td className="num">{int(m.qty)}</td><td>{m.note}</td></tr>)}</tbody>
              </table></div>
            </section>)}
        </>)}
    </Loading>
  );
}
