import React from 'react';
import { Link } from 'react-router-dom';
import { useApi } from '../../api.js';
import { Loading } from '../../components.jsx';
import { inr, int } from '../../format.js';
import { STEPS, StatusPill, SyncBar, PiCell } from './common.jsx';

const Kpi = ({ label, value, sub }) => (
  <div className="card kpi"><div className="label">{label}</div><div className="big">{value}</div><div className="sub">{sub || ' '}</div></div>
);

export default function WholesaleOverview() {
  const { data, error, loading } = useApi('/wholesale/overview');
  const by = (k) => (data && data.byStatus[k]) || { count: 0, amount: 0 };
  return (
    <div className="page">
      <div className="filters" style={{ justifyContent: 'space-between' }}>
        <h1 style={{ margin: 0 }}>Wholesale overview</h1>
        <SyncBar />
      </div>
      <p className="lede">Every row of the Wholesale sheet. Open, complete rows join the Dispatch queue by themselves; their customers are stored by name under Customers.</p>
      <Loading error={error} loading={loading}>
        {data && (
          <>
            {data.totals.orders === 0 && <div className="banner">No orders yet. Press “Refresh from sheet” once the sheet has rows.</div>}
            <div className="grid">
              <Kpi label="Orders" value={int(data.totals.orders)} sub="in the sheet" />
              <Kpi label="Order value" value={inr(data.totals.amount)} sub={`average ${inr(data.totals.average)}`} />
              <Kpi label="Customers" value={int(data.totals.customers)} sub="names stored" />
              <Kpi label="Waiting in Dispatch queue" value={int(by('queue').count + by('hold').count)} sub={by('hold').count ? `${by('hold').count} on hold` : inr(by('queue').amount)} />
              <Kpi label="Dispatched" value={int(by('dispatched').count)} sub={inr(by('dispatched').amount)} />
              <Kpi label="Delivered" value={int(by('delivered').count)} sub={inr(by('delivered').amount)} />
            </div>

            <div className="section card">
              <div className="filters" style={{ justifyContent: 'space-between' }}>
                <h2 style={{ margin: 0 }}>Dispatch queue</h2>
                <Link to="/orders/shopify-desk/dispatch">Open the queue →</Link>
              </div>
              <div className="wh-steps">
                {STEPS.map(([k, label], i) => (
                  <div key={k} className="wh-step"><span className="wh-stepno">{i + 1}</span><b>{int(data.queueSteps[k] || 0)}</b><span className="muted">{label}</span></div>
                ))}
              </div>
            </div>

            {data.needsDetails.length > 0 && (
              <div className="banner warn">
                {data.needsDetails.length} {data.needsDetails.length === 1 ? 'row is' : 'rows are'} not in the Dispatch queue yet because details are missing in the sheet:{' '}
                {data.needsDetails.slice(0, 6).map((o) => `${o.name} (row ${o.sheetRow}: ${o.missing.join(' + ')})`).join('; ')}{data.needsDetails.length > 6 ? '…' : ''}. Fill them in and they join the queue on the next check.
              </div>
            )}

            <div className="section card">
              <h2>Latest orders</h2>
              <div className="tablewrap">
                <table>
                  <thead><tr><th>Order</th><th>Customer</th><th className="num">Amount</th><th>Status</th><th>AWB</th><th>PI</th></tr></thead>
                  <tbody>
                    {data.recent.map((o) => (
                      <tr key={o.sheetRow}>
                        <td>{o.orderName}</td>
                        <td><Link to={`/orders/customers/${encodeURIComponent(o.customerKey)}`}>{o.name}</Link></td>
                        <td className="num">{inr(o.amount)}</td>
                        <td><StatusPill status={o.status} /></td>
                        <td>{o.awb || <span className="muted">—</span>}</td>
                        <td><PiCell value={o.piLink} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))' }}>
              <div className="card">
                <h2>Top customers</h2>
                <div className="tablewrap"><table>
                  <thead><tr><th>Name</th><th className="num">Orders</th><th className="num">Value</th></tr></thead>
                  <tbody>{data.topCustomers.map((c) => (
                    <tr key={c.key}><td><Link to={`/orders/customers/${encodeURIComponent(c.key)}`}>{c.name}</Link></td><td className="num">{int(c.orders)}</td><td className="num">{inr(c.totalAmount)}</td></tr>
                  ))}</tbody>
                </table></div>
              </div>
              <div className="card">
                <h2>Customer feedback</h2>
                {data.feedback.length === 0 ? <p className="muted">Nothing written in the Feedback column yet.</p> : (
                  <ul className="wh-feedback">{data.feedback.map((f) => <li key={f.sheetRow}><b>{f.name}</b><span>{f.feedback}</span></li>)}</ul>
                )}
              </div>
            </div>
          </>
        )}
      </Loading>
    </div>
  );
}
