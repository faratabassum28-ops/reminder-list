import React, { useEffect, useMemo, useState } from 'react';
import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { api, useApi } from '../api.js';
import { Loading } from '../components.jsx';
import { useToast } from '../deskUi.jsx';
import { fmtWhen, isAdmin, useAutoRefresh } from '../flowUi.js';
import { int } from '../format.js';
import { can, useStaff } from '../staff.jsx';
import { scoped } from '../brand.js';
import StockCount from './StockCount.jsx';
import { Empty, OrderDrawer, useDebounced, usePager } from './desk/shared.jsx';
import { CourierPage, RtoCheckSheet, RTO_RESULT_TONE, Stat } from './courier/courierUi.jsx';

// One colour per place a unit can be, always the same, with the name beside it everywhere (never colour alone).
const B = {
  outbound: { label: 'On the way to customer', short: 'On the way', color: '#3b4a96', tone: '' },
  delivered: { label: 'Delivered', short: 'Delivered', color: '#1c7c6c', tone: 'good' },
  rto_back: { label: 'RTO on the way back', short: 'RTO coming back', color: '#c4661f', tone: 'warn' },
  rto_origin: { label: 'RTO reached us, to check in', short: 'RTO at our door', color: '#d99a3a', tone: 'warn' },
  rto_check: { label: 'RTO received, to verify', short: 'To verify', color: '#9a8fc9', tone: 'violet' },
  rto_fine: { label: 'RTO received - fine', short: 'Back fine', color: '#6fb7a6', tone: 'good' },
  rto_damaged: { label: 'RTO - product damaged', short: 'Damaged', color: '#b3261e', tone: 'bad' },
  rto_wrong: { label: 'RTO - wrong product', short: 'Wrong product', color: '#6a55b3', tone: 'violet' },
  lost: { label: 'Lost', short: 'Lost', color: '#4a5565', tone: '' },
  cancelled: { label: 'Cancelled at courier', short: 'Cancelled', color: '#a3abb7', tone: '' },
  no_awb: { label: 'No AWB yet', short: 'No AWB yet', color: '#a3abb7', tone: '' },
};
const STACK = ['delivered', 'outbound', 'rto_back', 'rto_origin', 'rto_check', 'rto_fine', 'rto_damaged', 'rto_wrong', 'lost'];
const CHIPS = [
  ['awb', 'All with AWB'], ['outbound', 'On the way'], ['delivered', 'Delivered'], ['rto_open', 'RTO coming back'], ['rto_checked', 'RTO checked in'],
  ['rto_fine', 'Back fine'], ['rto_damaged', 'Damaged'], ['rto_wrong', 'Wrong product'], ['lost', 'Lost'], ['no_awb', 'No AWB yet'], ['cancelled', 'Cancelled'],
];
const PRESETS = [['all_time', 'All time'], ['today', 'Today'], ['yesterday', 'Yesterday'], ['this_week', 'This week'], ['last_week', 'Last week'], ['this_month', 'This month']];
const todayIst = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const KEY = 'inventoryFilters';
const saved = () => { try { return JSON.parse(localStorage.getItem(scoped(KEY))) || {}; } catch { return {}; } };
const PAGE = 50;
const TABS = [['stock', 'Warehouse & Office'], ['overview', 'Overview'], ['products', 'Products'], ['returns', 'Returns (RTO)'], ['orders', 'Orders'], ['awb', 'AWB check']];
const pct = (v) => (v == null ? '—' : `${v}%`);
const shortDay = (ymd) => new Date(`${ymd}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
const HEALTH = { ok: ['In stock', 'good'], low: ['Running low', 'warn'], out: ['Out of stock', 'bad'], oversold: ['More sent than the count', 'bad'] };

function Legend3({ keys }) {
  return <div className="inv-legend">{keys.map((k) => <span key={k}><i style={{ background: B[k].color }} />{B[k].short}</span>)}</div>;
}

// Where do this product's units sit? One thin stacked bar, a 2px gap between segments, full width = every unit that has an AWB.
function UnitBar({ p, big }) {
  const total = STACK.reduce((n, k) => n + (p[k] || 0), 0);
  if (!total) return <div className={`inv-bar ${big ? 'big' : ''} empty`}><span className="muted">nothing shipped</span></div>;
  return (
    <div className={`inv-bar ${big ? 'big' : ''}`} role="img" aria-label={STACK.filter((k) => p[k]).map((k) => `${B[k].short} ${p[k]}`).join(', ')}>
      {STACK.filter((k) => p[k] > 0).map((k) => <i key={k} style={{ flex: p[k], background: B[k].color }} title={`${B[k].label}: ${int(p[k])}`} />)}
    </div>
  );
}

function OpeningCell({ p, admin, onSave }) {
  const [edit, setEdit] = useState(false); const [v, setV] = useState(String(p.initial));
  useEffect(() => { setV(String(p.initial)); }, [p.initial]);
  if (!admin) return <>{int(p.initial)}</>;
  if (!edit) return <button className="link inv-edit" onClick={(e) => { e.stopPropagation(); setEdit(true); }} title="Change opening stock for this product">{int(p.initial)}{p.custom ? <sup> ✎</sup> : null}</button>;
  const done = async (apply) => { setEdit(false); if (apply && String(p.initial) !== v) await onSave(p, v); };
  return <input className="inv-num" type="number" min="0" autoFocus value={v} onClick={(e) => e.stopPropagation()} onChange={(e) => setV(e.target.value)} onBlur={() => done(true)} onKeyDown={(e) => { if (e.key === 'Enter') done(true); if (e.key === 'Escape') done(false); }} aria-label={`Opening stock for ${p.name}`} />;
}

function ChartTip({ active, payload, label, labelFmt }) {
  if (!active || !payload || !payload.length) return null;
  return <div className="tip"><b>{labelFmt ? labelFmt(label) : label}</b>{payload.filter((x) => x.value).map((x) => <div key={x.dataKey}><span><i className="dot" style={{ background: x.color || x.fill }} />{x.name}</span><b>{int(x.value)}</b></div>)}</div>;
}

export default function InventoryPage() {
  const { user } = useStaff();
  const actor = can(user, 'confirmation') || can(user, 'packing');
  const admin = isAdmin(user);
  const s0 = saved();
  const [win, setWin] = useState(PRESETS.some(([k]) => k === s0.win) || s0.win === 'custom' ? s0.win : 'all_time');
  const [from, setFrom] = useState(s0.from || ''); const [to, setTo] = useState(s0.to || '');
  const [by, setBy] = useState(s0.by === 'variant' ? 'variant' : 'product');
  const [tab, setTab] = useState(TABS.some(([k]) => k === s0.tab) ? s0.tab : 'stock');
  const [pq, setPq] = useState(''); const [hf, setHf] = useState('all'); // product search + stock-health filter
  useEffect(() => { try { localStorage.setItem(scoped(KEY), JSON.stringify({ win, from, to, by, tab })); } catch { /* fine */ } }, [win, from, to, by, tab]);
  const custom = win === 'custom'; const ready = !custom || (from && to && from <= to);
  const base = { window: win, ...(custom ? { from, to } : {}), by };

  const [prod, setProd] = useState(null); // a product key: the order list below shows only that product
  const [bucket, setBucket] = useState('awb');
  const [q, setQ] = useState(''); const qd = useDebounced(q);
  const pager = usePager(0, PAGE, [win, from, to, by, prod, bucket, qd]);

  const rep = useApi('/desk/inventory', base, ready);
  const list = useApi('/desk/inventory/orders', { ...base, bucket, ...(prod ? { product: prod } : {}), q: qd, page: pager.page, limit: PAGE }, ready);
  useAutoRefresh(() => { rep.reload(); list.reload(); }, 60);
  useEffect(() => { const on = () => { rep.reload(); list.reload(); }; window.addEventListener('desk-refresh', on); return () => window.removeEventListener('desk-refresh', on); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const [toast, show] = useToast();
  const [sheet, setSheet] = useState(null); const [open, setOpen] = useState(null);
  const d = rep.data; const t = d && d.total;
  const max = todayIst();
  const pages = list.data ? Math.max(1, Math.ceil(list.data.total / PAGE)) : 1;
  const reloadAll = () => { rep.reload(); list.reload(); };
  const shownProducts = d ? d.products : [];
  const productName = prod && shownProducts.find((p) => p.key === prod);

  const saveOpening = async (p, v) => {
    try { await api.put('/desk/inventory/config', { initial: { [p.key]: { name: p.name, qty: v === '' ? null : v } } }); show(`${p.name}: opening stock is now ${v === '' ? 'the default' : v}.`); rep.reload(); }
    catch (e) { show(e.message, 'err'); }
  };
  const saveDefault = async (v) => {
    try { await api.put('/desk/inventory/config', { defaultInitial: v }); show(`Opening stock for products without their own count: ${v}.`); rep.reload(); }
    catch (e) { show(e.message, 'err'); }
  };

  const barData = useMemo(() => shownProducts.filter((p) => p.shipped > 0).sort((a, b) => b.shipped - a.shipped).slice(0, 12).map((p) => ({ name: p.name.length > 26 ? `${p.name.slice(0, 25)}…` : p.name, full: p.name, ...Object.fromEntries(STACK.map((k) => [k, p[k]])) })), [shownProducts]);
  const outcome = t ? [['rto_fine', t.rto_fine], ['rto_damaged', t.rto_damaged], ['rto_wrong', t.rto_wrong], ['rto_check', t.rto_check + t.rto_origin], ['rto_back', t.rto_back]] : [];
  const outcomeMax = Math.max(1, ...outcome.map(([, n]) => n));
  const awbCount = d ? d.awbOrders : null;
  const toCheckUnits = t ? t.rto_origin + t.rto_check : 0;
  const lowN = shownProducts.filter((p) => p.health === 'low').length;
  const outN = shownProducts.filter((p) => p.health === 'out' || p.health === 'oversold').length;
  const okN = shownProducts.length - lowN - outN;
  const oldReturns = d ? (d.aging.find((a) => a.label === '11+ days') || {}).orders || 0 : 0;
  const visibleProducts = shownProducts.filter((p) => (hf === 'all' || (hf === 'out' ? p.health === 'out' || p.health === 'oversold' : p.health === hf)) && (!pq.trim() || p.name.toLowerCase().includes(pq.trim().toLowerCase())));
  const goOrders = (b, keepProd) => { setBucket(b); if (!keepProd) setProd(null); setTab('orders'); window.scrollTo({ top: 0, behavior: 'smooth' }); };
  const pickProduct = (key) => { setProd(key); setBucket('awb'); setTab('orders'); window.scrollTo({ top: 0, behavior: 'smooth' }); };
  const ordersTotal = list.data ? list.data.total : null;
  const badge = { products: d ? shownProducts.length : null, returns: t ? t.comingBack : null, orders: ordersTotal };
  const Kpi = ({ onGo, children }) => <div className="inv-kpi" role="button" tabIndex={0} onClick={onGo} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onGo(); } }}>{children}</div>;


  return (
    <CourierPage
      title="Inventory"
      sub="Every product from its opening count: on the way, delivered, coming back, and the condition of returns. Only orders with an AWB count as having left."
    >
      {tab !== 'stock' && <div className="inv-filterbar">
        <div className="tp-presets" role="tablist" aria-label="Time period (by order date)">
          {PRESETS.map(([k, l]) => <button key={k} role="tab" aria-selected={win === k} className={win === k ? 'on' : ''} onClick={() => setWin(k)}>{l}</button>)}
        </div>
        <div className={`tp-dates ${custom ? 'on' : ''}`}>
          <label>From <input type="date" max={max} value={from || (d && d.range.start) || ''} onChange={(e) => { if (!e.target.value) return; setWin('custom'); setFrom(e.target.value); if (!to || to < e.target.value) setTo(e.target.value); }} /></label>
          <label>To <input type="date" max={max} value={to || (d && d.range.end) || ''} onChange={(e) => { if (!e.target.value) return; setWin('custom'); setTo(e.target.value); if (!from || from > e.target.value) setFrom(e.target.value); }} /></label>
        </div>
        <div className="seg" role="tablist" aria-label="Group by">
          <button role="tab" aria-selected={by === 'product'} className={by === 'product' ? 'on' : ''} onClick={() => { setBy('product'); setProd(null); }}>By product</button>
          <button role="tab" aria-selected={by === 'variant'} className={by === 'variant' ? 'on' : ''} onClick={() => { setBy('variant'); setProd(null); }} title="Split a product by its variants (size, language ...)">By variant</button>
        </div>
      </div>}
      {!ready && <div className="banner inv-pad">Pick both a “From” and a “To” date.</div>}

      <nav className="inv-tabs" role="tablist" aria-label="Inventory sections">
        {TABS.map(([k, l]) => (
          <button key={k} role="tab" aria-selected={tab === k} className={`${tab === k ? 'on' : ''} ${k === 'returns' && toCheckUnits ? 'alert' : ''}`} onClick={() => { setTab(k); window.scrollTo({ top: 0 }); }}>
            {l}{badge[k] != null && <b>{int(badge[k])}</b>}
          </button>))}
        {prod && <button className="inv-prodpill" onClick={() => setProd(null)} title="Clear the product filter">Product: {productName ? productName.name : '…'} ✕</button>}
      </nav>

      {tab === 'stock' && <StockCount admin={admin} canMove={can(user, 'packing')} show={show} />}

      {/* ───────── OVERVIEW ───────── */}
      {tab === 'overview' && (
        <Loading error={rep.error} loading={(rep.loading && !d) || !ready}>
          {d && t && (
            <>
              {(toCheckUnits > 0 || outN > 0 || lowN > 0 || d.noAwb.orders > 0 || oldReturns > 0) && (
                <section className="inv-attn" aria-label="Needs attention">
                  {toCheckUnits > 0 && <button className="warn" onClick={() => setTab('returns')}><b>{int(toCheckUnits)}</b><span>returned units waiting to be checked in</span></button>}
                  {oldReturns > 0 && <button className="bad" onClick={() => setTab('returns')}><b>{int(oldReturns)}</b><span>returns travelling 11+ days</span></button>}
                  {outN > 0 && <button className="bad" onClick={() => { setHf('out'); setTab('products'); }}><b>{int(outN)}</b><span>products out of stock</span></button>}
                  {lowN > 0 && <button className="warn" onClick={() => { setHf('low'); setTab('products'); }}><b>{int(lowN)}</b><span>products running low</span></button>}
                  {d.noAwb.orders > 0 && <button className="warn" onClick={() => goOrders('no_awb')}><b>{int(d.noAwb.orders)}</b><span>orders without an AWB yet</span></button>}
                </section>)}

              <div className="sd-stats inv-kpis">
                <Kpi onGo={() => setTab('products')}><Stat label="Opening stock" value={int(t.initial)} sub={`${int(t.products)} products · default ${d.config.defaultInitial} each`} tone="" /></Kpi>
                <Kpi onGo={() => setTab('products')}><Stat label="Available now" value={int(t.available)} sub={t.projected !== t.available ? `${int(t.projected)} if every returning parcel is fine` : 'On the shelf'} tone={t.available <= 0 ? 'bad' : 'good'} /></Kpi>
                <Kpi onGo={() => goOrders('outbound')}><Stat label="On the way to customers" value={int(t.outbound)} sub="Picked up or in transit, AWB made" tone="" /></Kpi>
                <Kpi onGo={() => goOrders('delivered')}><Stat label="Delivered" value={int(t.delivered)} sub={`${pct(t.deliveredPct)} of closed shipments`} tone="good" /></Kpi>
                <Kpi onGo={() => goOrders('rto_open')}><Stat label="RTO on the way back" value={int(t.comingBack)} sub={`${int(t.rto_back)} travelling · ${int(t.rto_origin + t.rto_check)} at our door`} tone={t.comingBack ? 'warn' : ''} /></Kpi>
                <Kpi onGo={() => goOrders('rto_checked')}><Stat label="RTO checked in" value={int(t.rto_fine + t.rto_damaged + t.rto_wrong)} sub={`${int(t.rto_fine)} fine · ${int(t.rto_damaged)} damaged · ${int(t.rto_wrong)} wrong`} tone={t.rto_damaged + t.rto_wrong ? 'bad' : 'good'} /></Kpi>
                <Kpi onGo={() => goOrders('no_awb')}><Stat label="No AWB yet" value={int(d.noAwb.units)} sub={`${int(d.noAwb.orders)} orders, not counted as sent`} tone={d.noAwb.orders ? 'warn' : ''} /></Kpi>
              </div>

              <section className="inv-grid2 even">
                <div className="card inv-card">
                  <div className="inv-head"><h2>Where every unit is</h2><span className="muted">{int(awbCount)} orders with an AWB · {d.range.label}</span></div>
                  <UnitBar p={t} big />
                  <Legend3 keys={STACK} />
                  <p className="muted inv-note">Opening {int(t.initial)} = {int(t.available)} available + {int(t.initial - t.available)} off the shelf (on the way, delivered, coming back, damaged, wrong, lost). Parcels that come back fine are not counted as gone.</p>
                </div>
                <div className="card inv-card">
                  <div className="inv-head"><h2>Stock health</h2><span className="muted">{int(shownProducts.length)} products</span></div>
                  <div className="inv-health">
                    <button onClick={() => { setHf('ok'); setTab('products'); }}><b className="good-text">{int(okN)}</b><span>In stock</span></button>
                    <button onClick={() => { setHf('low'); setTab('products'); }}><b className={lowN ? 'warn-text' : ''}>{int(lowN)}</b><span>Running low</span></button>
                    <button onClick={() => { setHf('out'); setTab('products'); }}><b className={outN ? 'bad-text' : ''}>{int(outN)}</b><span>Out / oversold</span></button>
                  </div>
                  <p className="muted inv-note">Tap a number to see just those products.</p>
                </div>
              </section>

              <section className="card inv-card">
                <div className="inv-head"><h2>Last 30 days</h2><span className="muted">units, by the day the order was placed</span></div>
                <div style={{ width: '100%', height: 230 }}>
                  <ResponsiveContainer>
                    <LineChart data={d.daily} margin={{ left: 0, right: 12, top: 8, bottom: 0 }}>
                      <CartesianGrid vertical={false} stroke="#eceee9" />
                      <XAxis dataKey="date" tickFormatter={shortDay} tick={{ fontSize: 12, fill: '#7b8594' }} axisLine={false} tickLine={false} minTickGap={24} />
                      <YAxis allowDecimals={false} width={32} tick={{ fontSize: 12, fill: '#7b8594' }} axisLine={false} tickLine={false} />
                      <Tooltip content={<ChartTip labelFmt={shortDay} />} />
                      <Legend iconType="plainline" wrapperStyle={{ fontSize: 12 }} />
                      <Line type="monotone" dataKey="shipped" name="Sent (AWB)" stroke="#1c2431" strokeWidth={2} dot={false} activeDot={{ r: 4 }} />
                      <Line type="monotone" dataKey="delivered" name="Delivered" stroke={B.delivered.color} strokeWidth={2} dot={false} activeDot={{ r: 4 }} />
                      <Line type="monotone" dataKey="rto" name="RTO" stroke={B.rto_back.color} strokeWidth={2} dot={false} strokeDasharray="5 3" activeDot={{ r: 4 }} />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </section>
            </>)}
        </Loading>)}

      {/* ───────── PRODUCTS ───────── */}
      {tab === 'products' && (
        <Loading error={rep.error} loading={(rep.loading && !d) || !ready}>
          {d && t && (
            <>
              <section className="card inv-card">
                <div className="inv-head">
                  <h2>Units per product</h2><span className="muted">top {barData.length}, by units sent</span>
                </div>
                {barData.length === 0 ? <Empty title="Nothing shipped yet">Orders appear here once they have an AWB.</Empty> : (
                  <div style={{ width: '100%', height: Math.max(180, barData.length * 34 + 40) }}>
                    <ResponsiveContainer>
                      <BarChart data={barData} layout="vertical" margin={{ left: 8, right: 16, top: 4, bottom: 0 }} barCategoryGap={6}>
                        <CartesianGrid horizontal={false} stroke="#eceee9" />
                        <XAxis type="number" allowDecimals={false} tick={{ fontSize: 12, fill: '#7b8594' }} axisLine={false} tickLine={false} />
                        <YAxis type="category" dataKey="name" width={150} tick={{ fontSize: 12, fill: '#4a5565' }} axisLine={false} tickLine={false} />
                        <Tooltip content={<ChartTip labelFmt={(l) => (barData.find((x) => x.name === l) || {}).full || l} />} cursor={{ fill: 'rgba(28,36,49,.05)' }} />
                        {STACK.map((k, i) => <Bar key={k} dataKey={k} name={B[k].short} stackId="u" fill={B[k].color} stroke="#fff" strokeWidth={1} radius={i === STACK.length - 1 ? [0, 4, 4, 0] : 0} />)}
                      </BarChart>
                    </ResponsiveContainer>
                  </div>)}
                <Legend3 keys={STACK} />
              </section>

              <section className="inv-sec">
                <div className="inv-head">
                  <h2>Product-wise inventory</h2>
                  <span className="muted">Click a product to see its orders.{admin ? ' Click an opening number to change it.' : ''}</span>
                  {admin && <DefaultEditor value={d.config.defaultInitial} onSave={saveDefault} />}
                </div>
                <div className="inv-toolbar">
                  <input type="search" placeholder="Search a product…" value={pq} onChange={(e) => setPq(e.target.value)} aria-label="Search products" />
                  <div className="sd-chips" role="tablist" aria-label="Stock health">
                    {[['all', 'All', shownProducts.length], ['ok', 'In stock', okN], ['low', 'Running low', lowN], ['out', 'Out / oversold', outN]].map(([k, l, n]) => (
                      <button key={k} role="tab" aria-selected={hf === k} className={hf === k ? 'on' : ''} onClick={() => setHf(k)}>{l}<b>{n}</b></button>))}
                  </div>
                </div>
                {visibleProducts.length === 0 ? <Empty title="No products here">{shownProducts.length ? 'No product matches this search or filter.' : 'Nothing with an AWB in this period.'}</Empty> : (
                  <div className="tablewrap inv-scroll"><table className="sd-table inv-table">
                    <thead><tr>
                      <th>Product</th><th className="num">Opening</th><th className="num">Available</th><th className="num">On the way</th><th className="num">Delivered</th>
                      <th className="num">RTO coming back</th><th className="num">Back fine</th><th className="num">Damaged</th><th className="num">Wrong</th><th className="num">Lost</th>
                      <th className="num">Delivered %</th><th className="num">RTO %</th><th>Where the units are</th>
                    </tr></thead>
                    <tbody>{visibleProducts.map((p) => {
                      const [hl, ht] = HEALTH[p.health];
                      return (
                        <tr key={p.key} className={`click ${prod === p.key ? 'inv-sel' : ''}`} onClick={() => pickProduct(p.key)}>
                          <td className="inv-pname"><b>{p.name}</b><div className="muted">{int(p.orderCount)} orders · {int(p.shipped)} units sent</div></td>
                          <td className="num"><OpeningCell p={p} admin={admin} onSave={saveOpening} /></td>
                          <td className="num"><b>{int(p.available)}</b><div><span className={`cs-tag ${ht}`}>{hl}</span></div></td>
                          <td className="num">{int(p.outbound)}</td>
                          <td className="num">{int(p.delivered)}</td>
                          <td className="num">{int(p.comingBack)}{p.comingBack ? <div className="muted">{int(p.rto_origin + p.rto_check)} to check in</div> : null}</td>
                          <td className="num">{int(p.rto_fine)}</td>
                          <td className="num">{p.rto_damaged ? <span className="inv-bad">{int(p.rto_damaged)}</span> : 0}</td>
                          <td className="num">{p.rto_wrong ? <span className="inv-violet">{int(p.rto_wrong)}</span> : 0}</td>
                          <td className="num">{int(p.lost)}</td>
                          <td className="num">{pct(p.deliveredPct)}</td>
                          <td className="num">{pct(p.rtoPct)}</td>
                          <td className="inv-barcell"><UnitBar p={p} /></td>
                        </tr>);
                    })}</tbody>
                    <tfoot><tr>
                      <td className="inv-pname"><b>All products</b></td><td className="num"><b>{int(t.initial)}</b></td><td className="num"><b>{int(t.available)}</b></td><td className="num"><b>{int(t.outbound)}</b></td><td className="num"><b>{int(t.delivered)}</b></td>
                      <td className="num"><b>{int(t.comingBack)}</b></td><td className="num"><b>{int(t.rto_fine)}</b></td><td className="num"><b>{int(t.rto_damaged)}</b></td><td className="num"><b>{int(t.rto_wrong)}</b></td><td className="num"><b>{int(t.lost)}</b></td>
                      <td className="num"><b>{pct(t.deliveredPct)}</b></td><td className="num"><b>{pct(t.rtoPct)}</b></td><td />
                    </tr></tfoot>
                  </table></div>)}
              </section>
            </>)}
        </Loading>)}

      {/* ───────── RETURNS ───────── */}
      {tab === 'returns' && (
        <Loading error={rep.error} loading={(rep.loading && !d) || !ready}>
          {d && t && (
            <>
              <div className="sd-stats inv-kpis">
                <Kpi onGo={() => goOrders('rto_open')}><Stat label="Coming back" value={int(t.comingBack)} sub={`${int(t.rto_back)} travelling`} tone={t.comingBack ? 'warn' : ''} /></Kpi>
                <Kpi onGo={() => goOrders('rto_open')}><Stat label="To check in" value={int(toCheckUnits)} sub="Reached us, not verified yet" tone={toCheckUnits ? 'warn' : 'good'} /></Kpi>
                <Kpi onGo={() => goOrders('rto_fine')}><Stat label="Back fine" value={int(t.rto_fine)} sub="Back on the shelf" tone="good" /></Kpi>
                <Kpi onGo={() => goOrders('rto_damaged')}><Stat label="Damaged" value={int(t.rto_damaged)} sub={pct(t.damagedPct) !== '—' ? `${pct(t.damagedPct)} of checked incl. wrong` : 'Nothing checked yet'} tone={t.rto_damaged ? 'bad' : ''} /></Kpi>
                <Kpi onGo={() => goOrders('rto_wrong')}><Stat label="Wrong product" value={int(t.rto_wrong)} sub="Different item came back" tone={t.rto_wrong ? 'violet' : ''} /></Kpi>
              </div>
              <section className="inv-grid2 even">
                <div className="card inv-card">
                  <div className="inv-head"><h2>What came back (RTO)</h2><span className="muted">units</span></div>
                  <div className="inv-outcome">
                    {outcome.map(([k, n]) => (
                      <div key={k} className="inv-orow">
                        <span className="inv-oname"><i style={{ background: B[k].color }} />{k === 'rto_check' ? 'At our door, to check in' : k === 'rto_back' ? 'Still on the way back' : ({ rto_fine: 'Received - fine', rto_damaged: 'Product damaged', rto_wrong: 'Wrong product' }[k])}</span>
                        <span className="inv-otrack"><i style={{ width: `${(n / outcomeMax) * 100}%`, background: B[k].color }} /></span>
                        <b>{int(n)}</b>
                      </div>))}
                  </div>
                  <p className="muted inv-note">{t.damagedPct == null ? 'No parcel has been checked in yet.' : `${pct(t.damagedPct)} of the parcels checked in were damaged or the wrong product.`}</p>
                </div>
                <div className="card inv-card">
                  <div className="inv-head"><h2>How long open returns have been travelling</h2></div>
                  <div className="inv-aging">
                    {d.aging.map((a) => <div key={a.label} className={a.orders && a.label === '11+ days' ? 'bad' : ''}><b>{int(a.orders)}</b><span>{a.label}</span></div>)}
                  </div>
                  <p className="muted inv-note">Orders still on their way back, grouped by days since the RTO started.</p>
                  <button className="btn ghost" style={{ marginTop: 10 }} onClick={() => goOrders('rto_open')}>See these orders →</button>
                </div>
              </section>
              {d.couriers.length > 0 && (
                <section className="card inv-card">
                  <div className="inv-head"><h2>By courier</h2><span className="muted">orders that have closed: delivered vs returned</span></div>
                  <div className="tablewrap"><table className="sd-table">
                    <thead><tr><th>Courier</th><th className="num">Delivered</th><th className="num">RTO</th><th className="num">RTO %</th><th className="num">Came back damaged / wrong</th></tr></thead>
                    <tbody>{d.couriers.map((c) => <tr key={c.courier}><td><b>{c.courier}</b></td><td className="num">{int(c.delivered)}</td><td className="num">{int(c.rto)}</td><td className="num">{pct(Math.round((c.rto / Math.max(1, c.delivered + c.rto)) * 1000) / 10)}</td><td className="num">{int(c.damaged)}</td></tr>)}</tbody>
                  </table></div>
                </section>)}
            </>)}
        </Loading>)}

      {/* ───────── ORDERS ───────── */}
      {tab === 'orders' && (
        <section className="inv-sec" id="inv-orders">
          <div className="inv-head">
            <h2>Orders behind the numbers{productName ? ` · ${productName.name}` : ''}</h2>
            {prod && <button className="btn ghost" onClick={() => setProd(null)}>Show all products ✕</button>}
          </div>
          <div className="sd-chips" role="tablist" aria-label="Show">
            {CHIPS.map(([k, l]) => {
              const c = list.data && list.data.counts;
              const n = !c ? null : k === 'awb' ? Object.entries(c).filter(([b]) => b !== 'no_awb').reduce((a, [, v]) => a + v, 0) : k === 'rto_open' ? c.rto_back + c.rto_origin + c.rto_check : k === 'rto_checked' ? c.rto_fine + c.rto_damaged + c.rto_wrong : c[k];
              return <button key={k} role="tab" aria-selected={bucket === k} className={bucket === k ? 'on' : ''} onClick={() => setBucket(k)}>{l}<b>{n == null ? '–' : n}</b></button>;
            })}
          </div>
          <div className="filters"><input type="search" placeholder="Search order number, AWB, name or product" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search" /></div>
          <Loading error={list.error} loading={(list.loading && !list.data) || !ready}>
            {list.data && (list.data.items.length === 0
              ? <Empty title="No orders here">{q || prod || bucket !== 'awb' ? 'Try another filter or search.' : 'No order with an AWB in this period.'}</Empty>
              : (
                <>
                  <div className="inv-scroll"><OrderTable items={list.data.items} onOpen={setOpen} onCheck={actor ? setSheet : null} /></div>
                  {list.data.total > PAGE && <div className="pager"><button className="btn ghost" disabled={pager.page <= 1} onClick={() => pager.setPage(pager.page - 1)}>Previous</button><span>Page {pager.page} of {pages}</span><button className="btn ghost" disabled={pager.page >= pages} onClick={() => pager.setPage(pager.page + 1)}>Next</button></div>}
                </>
              ))}
          </Loading>
        </section>)}

      {/* ───────── AWB CHECK ───────── */}
      {tab === 'awb' && (
        <div className="inv-awbtab">
          <AwbCheck by={by} onOpen={setOpen} onCheck={actor ? setSheet : null} />
        </div>)}

      {sheet && <RtoCheckSheet o={sheet} show={show} onClose={() => setSheet(null)} onDone={() => { setSheet(null); reloadAll(); }} />}
      {open && <OrderDrawer orderId={open} onClose={() => setOpen(null)} />}
      {toast}
    </CourierPage>
  );
}

function DefaultEditor({ value, onSave }) {
  const [v, setV] = useState(String(value));
  useEffect(() => { setV(String(value)); }, [value]);
  return (
    <label className="inv-default">Default opening stock
      <input type="number" min="0" value={v} onChange={(e) => setV(e.target.value)} onBlur={() => { if (v !== '' && Number(v) !== value) onSave(Number(v)); }} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
    </label>
  );
}

const isRtoBucket = (b) => b === 'rto_back' || b === 'rto_origin' || b === 'rto_check' || b === 'rto_fine' || b === 'rto_damaged' || b === 'rto_wrong';

function OrderTable({ items, onOpen, onCheck }) {
  return (
    <div className="tablewrap"><table className="sd-table">
      <thead><tr><th>Order</th><th>AWB</th><th>Products</th><th>Courier / status</th><th>Where it is</th><th>RTO since</th><th>Check-in</th></tr></thead>
      <tbody>{items.map((o) => {
        const b = B[o.bucket];
        return (
          <tr key={o.orderId} className="click" onClick={() => onOpen(o.orderId)}>
            <td><b>{o.orderName}</b><div className="muted">{o.name || '—'}{o.city ? ` · ${o.city}` : ''}</div></td>
            <td>{o.hasAwb ? <><span className="inv-awb ok" title="AWB is there">✓</span> {o.awb}</> : <span className="cs-tag warn">No AWB</span>}</td>
            <td className="wrap">{o.items.map((i) => <div key={i.key}>{i.name} <span className="muted">× {i.qty}</span></div>)}</td>
            <td>{o.courier || '—'}<div className="muted">{o.status || ''}</div></td>
            <td><span className={`cs-tag ${b.tone}`}>{b.label}</span></td>
            <td>{o.since ? fmtWhen(o.since) : '—'}<div className="muted">{o.days == null ? '' : o.days === 0 ? 'today' : `${o.days} day${o.days === 1 ? '' : 's'} ago`}</div></td>
            <td onClick={(e) => e.stopPropagation()}>
              {o.check
                ? <div><span className={`cs-tag ${RTO_RESULT_TONE[o.check.result] || ''}`}>{o.check.label}</span><div className="muted">{o.check.by} · {fmtWhen(o.check.at)}</div>{onCheck && <button className="link" onClick={() => onCheck(o)}>Change</button>}</div>
                : isRtoBucket(o.bucket) ? (onCheck ? <button className="btn good" onClick={() => onCheck(o)}>Check in</button> : <span className="muted">Not yet</span>) : <span className="muted">—</span>}
            </td>
          </tr>);
      })}</tbody>
    </table></div>
  );
}

// "If the AWB is there, check it": type an AWB or an order number and see at once whether it exists, what is in it and where it stands.
function AwbCheck({ by, onOpen, onCheck }) {
  const [v, setV] = useState(''); const [res, setRes] = useState(null); const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const go = async (e) => {
    e.preventDefault();
    if (!v.trim()) return;
    setBusy(true); setErr('');
    try { setRes(await api.get('/desk/inventory/awb', { q: v.trim(), by })); } catch (x) { setErr(x.message); setRes(null); } finally { setBusy(false); }
  };
  return (
    <section className="card inv-card inv-awbcheck">
      <form onSubmit={go} className="inv-awbform">
        <label htmlFor="inv-awb"><b>AWB check</b><span className="muted"> · type an AWB or order number to see if it exists, what is inside and where it is</span></label>
        <div><input id="inv-awb" type="search" value={v} onChange={(e) => setV(e.target.value)} placeholder="e.g. 14323410012345 or 2509" /><button className="btn" disabled={busy || !v.trim()}>{busy ? 'Checking…' : 'Check'}</button>{res && <button type="button" className="btn ghost" onClick={() => { setRes(null); setV(''); }}>Clear</button>}</div>
      </form>
      {err && <div className="banner err">{err}</div>}
      {res && !res.found && <div className="banner">{res.message}</div>}
      {res && res.found && <OrderTable items={res.items} onOpen={onOpen} onCheck={onCheck} />}
    </section>
  );
}
