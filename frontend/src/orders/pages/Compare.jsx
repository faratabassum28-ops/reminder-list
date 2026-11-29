import React, { useEffect, useMemo, useState } from 'react';
import { Bar, CartesianGrid, ComposedChart, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { fetchFor } from '../api.js';
import { ModeTabs } from '../components.jsx';
import { KPIS, delta, fmtValue, inr, int, pct } from '../format.js';
import './compare.css';

// MySoulOrders vs Atwaa Orders, side by side, for the same Daily / Weekly / Monthly / Yearly buckets.
const A = { id: 'mysoul', short: 'MySoulOrders', p: 'm_', color: '#3b4a96' };
const B = { id: 'atwaa', short: 'Atwaa Orders', p: 'a_', color: '#c4661f' };
const BRANDS2 = [A, B];

const VIEWS = {
  daily: { label: 'Daily', span: 'Last 30 days', unit: 'day', now: 'Today' },
  weekly: { label: 'Weekly', span: 'Last 12 weeks', unit: 'week', now: 'This week' },
  monthly: { label: 'Monthly', span: 'Last 12 months', unit: 'month', now: 'This month' },
  yearly: { label: 'Yearly', span: 'Last 5 years', unit: 'year', now: 'This year' },
};
const SUM = ['total', 'value', 'pending', 'confirmedYes', 'cancelled', 'dispatched', 'delivered', 'rtoCount', 'inTransit', 'netRevenue'];
const RATIOS = ['confirmation', 'cancellation', 'dispatch', 'ndr', 'ndrToRto', 'deliveredRate', 'rto'];

const fmtShort = (ymd, opts) => new Date(`${ymd}T00:00:00`).toLocaleDateString('en-IN', opts);
function labels(p, gran) {
  if (gran === 'yearly') return { label: fmtShort(p.key, { year: 'numeric' }), range: `Year ${fmtShort(p.key, { year: 'numeric' })}` };
  if (gran === 'monthly') return { label: fmtShort(p.key, { month: 'short', year: '2-digit' }), range: fmtShort(p.key, { month: 'long', year: 'numeric' }) };
  if (gran === 'weekly') return { label: fmtShort(p.key, { day: 'numeric', month: 'short' }), range: `Week ${fmtShort(p.key, { day: 'numeric', month: 'short' })} – ${fmtShort(p.end, { day: 'numeric', month: 'short' })}` };
  return { label: fmtShort(p.key, { day: 'numeric', month: 'short' }), range: fmtShort(p.key, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) };
}

// Add counts and add numerators / denominators, so a combined period gets a true rate rather than an average of rates.
function aggregate(blocks) {
  const o = {};
  SUM.forEach((k) => { o[k] = blocks.reduce((a, b) => a + (b[k] || 0), 0); });
  RATIOS.forEach((k) => {
    const n = blocks.reduce((a, b) => a + (b[k] ? b[k].n : 0), 0), d = blocks.reduce((a, b) => a + (b[k] ? b[k].d : 0), 0);
    o[k] = { v: d > 0 ? (n / d) * 100 : null, n, d };
  });
  o.aov = o.total ? o.value / o.total : null;
  o.closed = o.delivered + o.rtoCount; o.shipments = o.closed + o.inTransit;
  return o;
}

// Loads both workspaces at once. One failing (Atwaa not connected yet, say) never blocks the other.
// The data is stored together with the period it was loaded for: after a switch, old data is never shown under the new period.
function useBoth(gran) {
  const [st, setSt] = useState({ gran: null, res: {} });
  useEffect(() => {
    let live = true;
    const go = () => Promise.all(BRANDS2.map((b) => fetchFor(b.id, '/trends/overview', { granularity: gran }).then((data) => [b.id, { data }], (e) => [b.id, { error: e.message }])))
      .then((pairs) => { if (live) setSt({ gran, res: Object.fromEntries(pairs) }); });
    go();
    const on = () => go(); // new data landed: refresh quietly, no loading screen
    window.addEventListener('data-updated', on);
    return () => { live = false; window.removeEventListener('data-updated', on); };
  }, [gran]);
  const fresh = st.gran === gran;
  return { loading: !fresh, res: fresh ? st.res : {} };
}

// Placeholder shown while a period is loading: same shape as the real page, so nothing jumps.
function Skeleton({ view }) {
  const box = (h, k) => <div key={k} className="card cmp-sk" style={{ height: h }}><i /><i /><i /></div>;
  return (
    <div className="cmp-loading" role="status" aria-live="polite" aria-label={`Loading ${view.label.toLowerCase()} comparison`}>
      <div className="cmp-loadmsg"><span className="cmp-spin" />Loading {view.label.toLowerCase()} comparison…</div>
      <div className="cmp-now">{[1, 2, 3].map((k) => box(130, k))}</div>
      <div className="card cmp-sk" style={{ height: 300, marginTop: 18 }}><i /><i /><i /><i /><i /></div>
      <div className="two" style={{ marginTop: 18 }}>{[1, 2, 3, 4].map((k) => box(260, k))}</div>
    </div>
  );
}

const tickFmt = (f) => (v) => (f === 'pct' ? `${v}%` : f === 'inr' ? (v >= 100000 ? `₹${(v / 100000).toFixed(1)}L` : v >= 1000 ? `₹${Math.round(v / 1000)}k` : `₹${v}`) : v);
const FMT = { int, pct: (v) => pct(v), inr };

function Tip({ active, payload, fmt }) {
  if (!active || !payload || !payload.length) return null;
  const row = payload[0].payload;
  return (
    <div className="tip">
      <b>{row.range}{row.partial ? ' · so far' : ''}</b>
      {payload.map((p) => {
        const nd = row[`${p.dataKey}_nd`];
        return (
          <div key={p.dataKey}>
            <span><i className="dot" style={{ background: p.color || p.stroke || p.fill }} />{p.name}</span>
            <b>{p.value == null ? '–' : (FMT[fmt] || int)(p.value)}{nd ? <span className="muted"> ({nd})</span> : null}</b>
          </div>
        );
      })}
    </div>
  );
}

function CompareChart({ title, note, rows, metric, fmt = 'int', kind = 'bar', pctAxis }) {
  return (
    <div className="card">
      <h2>{title}</h2>
      {note && <p className="cap">{note}</p>}
      <div className="chart">
        <ResponsiveContainer>
          <ComposedChart data={rows} margin={{ top: 6, right: 12, bottom: 0, left: -6 }}>
            <CartesianGrid stroke="#eceee9" vertical={false} />
            <XAxis dataKey="label" tick={{ fontSize: 11 }} minTickGap={14} />
            <YAxis tick={{ fontSize: 11 }} tickFormatter={tickFmt(fmt)} domain={pctAxis ? [0, 100] : [0, 'auto']} allowDecimals={false} />
            <Tooltip content={<Tip fmt={fmt} />} />
            <Legend wrapperStyle={{ fontSize: 12 }} />
            {BRANDS2.map((b) => (kind === 'line'
              ? <Line key={b.id} type="monotone" dataKey={b.p + metric} name={b.short} stroke={b.color} strokeWidth={2} dot={rows.length < 16} connectNulls={false} isAnimationActive={false} />
              : <Bar key={b.id} dataKey={b.p + metric} name={b.short} fill={b.color} radius={[3, 3, 0, 0]} isAnimationActive={false} />))}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

// Which brand is ahead on a metric: higher wins when "up is good", lower wins when "up is bad".
function leader(kpi, a, b) {
  if (!kpi.up) return null;
  const av = kpi.type === 'pct' ? (a && a.v) : a, bv = kpi.type === 'pct' ? (b && b.v) : b;
  if (av == null || bv == null || av === bv) return null;
  return (av > bv) === (kpi.up === 'good') ? A : B;
}

function HeadToHead({ all, view }) {
  return (
    <div className="tablewrap">
      <table className="cmp-table">
        <thead>
          <tr><th>Metric · {view.span.toLowerCase()}</th><th className="num">{A.short}</th><th className="num">{B.short}</th><th className="num">Atwaa vs MySoul</th><th>Ahead</th></tr>
        </thead>
        <tbody>
          {KPIS.map((k) => {
            const a = k.get(all.m), b = k.get(all.a);
            const d = delta(k.type, b, a);
            const lead = leader(k, a, b);
            const cls = d && d.diff !== 0 && k.up ? ((d.diff > 0) === (k.up === 'good') ? 'good' : 'bad') : '';
            return (
              <tr key={k.key} title={k.hint}>
                <td>{k.label}</td>
                <td className={`num${lead === A ? ' win' : ''}`}>{fmtValue(k.type, a)}</td>
                <td className={`num${lead === B ? ' win' : ''}`}>{fmtValue(k.type, b)}</td>
                <td className="num">{d ? <span className={`chip ${cls}`}>{d.diff === 0 ? 'same' : `${d.diff > 0 ? '▲' : '▼'} ${d.text}`}</span> : <span className="muted">–</span>}</td>
                <td>{lead ? <span><i className="dot" style={{ background: lead.color }} /> {lead.short}</span> : <span className="muted">–</span>}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function NowCards({ view, last, prev }) {
  const card = (title, get, f) => {
    const a = last.m ? get(last.m) : 0, b = last.b ? get(last.b) : 0;
    const sum = (a || 0) + (b || 0);
    const pa = prev && prev.m ? get(prev.m) : null, pb = prev && prev.b ? get(prev.b) : null;
    const chip = (cur, was) => { const d = delta('count', cur, was); return d && d.diff !== 0 ? <span className={`chip ${d.diff > 0 ? 'good' : 'bad'}`} title={`vs the previous ${view.unit}`}>{d.diff > 0 ? '▲' : '▼'} {d.text}</span> : null; };
    return (
      <div className="card kpi">
        <div className="label"><span>{view.now}: {title}</span></div>
        <div className="row"><span><i className="dot" style={{ background: A.color }} /> {A.short} {chip(a, pa)}</span><b>{f(a)}</b></div>
        <div className="row"><span><i className="dot" style={{ background: B.color }} /> {B.short} {chip(b, pb)}</span><b>{f(b)}</b></div>
        <div className="cmp-share" title="Share of the combined total">
          <div style={{ width: `${sum ? (a / sum) * 100 : 50}%`, background: A.color }} />
          <div style={{ width: `${sum ? (b / sum) * 100 : 50}%`, background: B.color }} />
        </div>
        <div className="cmp-cap">{sum ? `${Math.round((a / sum) * 100)}% / ${Math.round((b / sum) * 100)}% of the combined ${title.toLowerCase()}` : 'Nothing yet'} · change vs previous {view.unit}</div>
      </div>
    );
  };
  return (
    <div className="cmp-now">
      {card('orders', (x) => x.total, int)}
      {card('order value', (x) => x.value, inr)}
      {card('net delivered revenue', (x) => x.netRevenue, inr)}
    </div>
  );
}

function PeriodTable({ rows, view }) {
  const pairs = [['Orders', 'total', int], ['Order value', 'value', inr], ['Avg order', 'aov', inr], ['Confirm %', 'confirmation', pct], ['Dispatch %', 'dispatch', pct], ['Delivered %', 'deliveredRate', pct], ['RTO %', 'rto', pct]];
  return (
    <div className="tablewrap">
      <table className="cmp-table">
        <thead>
          <tr><th rowSpan={2}>{view.unit[0].toUpperCase() + view.unit.slice(1)}</th>{pairs.map(([h]) => <th key={h} className="gh" colSpan={2}>{h}</th>)}</tr>
          <tr>{pairs.map(([h]) => [<th key={`${h}a`} className="num sep"><i className="dot" style={{ background: A.color }} />MySoul</th>, <th key={`${h}b`} className="num"><i className="dot" style={{ background: B.color }} />Atwaa</th>])}</tr>
        </thead>
        <tbody>
          {[...rows].reverse().map((r) => (
            <tr key={r.key}>
              <td className="lead">{r.range}{r.partial && <span className="chip" style={{ marginLeft: 8 }}>in progress</span>}</td>
              {pairs.map(([h, k, f]) => [
                <td key={`${h}a`} className="num sep" title={r[`${A.p}${k}_nd`] || ''}>{r[`${A.p}total`] === 0 && k !== 'total' ? <span className="muted">–</span> : f(r[A.p + k])}</td>,
                <td key={`${h}b`} className="num" title={r[`${B.p}${k}_nd`] || ''}>{r[`${B.p}total`] === 0 && k !== 'total' ? <span className="muted">–</span> : f(r[B.p + k])}</td>,
              ])}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function Compare() {
  const [gran, setGran] = useState(() => { try { const v = localStorage.getItem('oa-compare-gran'); return VIEWS[v] ? v : 'daily'; } catch (e) { return 'daily'; } });
  const [mode, setMode] = useState('All');
  useEffect(() => { try { localStorage.setItem('oa-compare-gran', gran); } catch (e) { /* not remembered */ } }, [gran]);
  const view = VIEWS[gran];
  const { loading, res } = useBoth(gran);
  const busy = loading;

  const m = useMemo(() => {
    if (loading) return null;
    const pts = (id) => (res[id] && res[id].data ? res[id].data.points : []);
    const byKey = (id) => new Map(pts(id).map((p) => [p.key, p]));
    const maps = { mysoul: byKey('mysoul'), atwaa: byKey('atwaa') };
    const keys = [...new Set([...pts('mysoul'), ...pts('atwaa')].map((p) => p.key))].sort();
    if (!keys.length) return null;
    const rows = keys.map((key) => {
      const pa = maps.mysoul.get(key), pb = maps.atwaa.get(key), ref = pa || pb;
      const r = { key, partial: ref.partial, ...labels(ref, gran) };
      [[A, pa], [B, pb]].forEach(([br, p]) => {
        const blk = p ? p[mode] : null;
        ['total', 'value', 'aov', 'netRevenue'].forEach((k) => { r[br.p + k] = blk ? blk[k] : (k === 'aov' ? null : 0); });
        RATIOS.forEach((k) => { r[br.p + k] = blk ? blk[k].v : null; r[`${br.p}${k}_nd`] = blk ? `${int(blk[k].n)} of ${int(blk[k].d)}` : ''; });
      });
      return r;
    });
    const blocksOf = (id) => keys.map((k) => maps[id].get(k)).filter(Boolean).map((p) => p[mode]);
    const all = { m: aggregate(blocksOf('mysoul')), a: aggregate(blocksOf('atwaa')) };
    const lastKey = keys[keys.length - 1], prevKey = keys[keys.length - 2];
    const pick = (id, k) => (k && maps[id].get(k) ? maps[id].get(k)[mode] : null);
    return {
      rows, all,
      last: { m: pick('mysoul', lastKey), b: pick('atwaa', lastKey) },
      prev: prevKey ? { m: pick('mysoul', prevKey), b: pick('atwaa', prevKey) } : null,
      start: (res.mysoul && res.mysoul.data && res.mysoul.data.start) || (res.atwaa && res.atwaa.data && res.atwaa.data.start),
    };
  }, [res, mode, gran, loading]);

  const errs = BRANDS2.filter((b) => res[b.id] && res[b.id].error);
  const none = m && m.all.m.total === 0 && m.all.a.total === 0;
  return (
    <>
      <div className="topbar">
        <div className="seg" role="tablist" aria-label="Comparison period">
          {Object.entries(VIEWS).map(([k, v]) => <button key={k} className={gran === k ? 'on' : ''} aria-pressed={gran === k} onClick={() => setGran(k)}>{v.label}<small> · {v.span.replace('Last ', '')}</small></button>)}
        </div>
        <ModeTabs value={mode} onChange={setMode} />
        <span className="range">{busy ? <span className="cmp-spin sm" /> : null}{m && m.start ? <><b>{view.span}</b> from {fmtShort(m.start, { day: 'numeric', month: 'short', year: 'numeric' })} (IST)</> : ''}</span>
        <span className="grow" />
        <span className="cmp-key">{BRANDS2.map((b) => <span key={b.id}><i style={{ background: b.color }} />{b.short}</span>)}</span>
      </div>
      <div className="page">
        <h1>MySoulOrders vs Atwaa Orders</h1>
        <p className="lede">Both workspaces, counted the same way (by order date, IST) and shown {gran === 'daily' ? 'day by day' : gran === 'weekly' ? 'week by week (Mon–Sun)' : gran === 'monthly' ? 'month by month' : 'year by year'}. Pick a payment mode above to compare only that mode. Hover a chart point or a percentage to see the count behind it.</p>
        {loading && <Skeleton view={view} />}
        {!loading && errs.map((b) => <div key={b.id} className="banner err">{b.short} could not be loaded: {res[b.id].error}</div>)}
        {!loading && !m && !errs.length && <div className="banner">No data yet.</div>}
        {m && !loading && (
          <div className="cmp-fade" key={gran}>
            {none && <div className="banner">No orders in either workspace for this period yet.</div>}
            <h2 className="sect">{view.now}, head to head</h2>
            <NowCards view={view} last={m.last} prev={m.prev} />

            <h2 className="sect">Whole {view.span.toLowerCase()}: who is ahead</h2>
            <HeadToHead all={m.all} view={view} />

            <h2 className="sect">Volume and revenue</h2>
            <div className="two">
              <CompareChart title="Orders" rows={m.rows} metric="total" />
              <CompareChart title="Order value" rows={m.rows} metric="value" fmt="inr" />
              <CompareChart title="Average order value" rows={m.rows} metric="aov" fmt="inr" kind="line" />
              <CompareChart title="Net delivered revenue" note="Order value of orders that ended Delivered." rows={m.rows} metric="netRevenue" fmt="inr" />
            </div>

            <h2 className="sect">Confirmation, dispatch and delivery</h2>
            <div className="two">
              <CompareChart title="Confirmation %" rows={m.rows} metric="confirmation" fmt="pct" kind="line" pctAxis />
              <CompareChart title="Cancellation %" rows={m.rows} metric="cancellation" fmt="pct" kind="line" pctAxis />
              <CompareChart title="Dispatch %" rows={m.rows} metric="dispatch" fmt="pct" kind="line" pctAxis />
              <CompareChart title="Delivered %" note="Recent points rest on few closed shipments; hover to see the count." rows={m.rows} metric="deliveredRate" fmt="pct" kind="line" pctAxis />
              <CompareChart title="RTO %" rows={m.rows} metric="rto" fmt="pct" kind="line" pctAxis />
              <CompareChart title="NDR %" rows={m.rows} metric="ndr" fmt="pct" kind="line" pctAxis />
            </div>

            <h2 className="sect">Every {view.unit}, in numbers</h2>
            <PeriodTable rows={m.rows} view={view} />
          </div>
        )}
      </div>
    </>
  );
}
