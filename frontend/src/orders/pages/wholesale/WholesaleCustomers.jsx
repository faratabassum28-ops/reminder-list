import React, { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useApi } from '../../api.js';
import { useDebouncedValue } from '../../../hooks/useDebouncedValue.js';
import { Loading } from '../../components.jsx';
import { inr, int } from '../../format.js';
import { StatusPill, SyncBar, PiCell } from './common.jsx';

const phoneText = (p) => (p && p.length ? p.map((x) => x.replace(/(\d{5})(\d{5})/, '$1 $2')).join(', ') : '');

// The customers stored from the Wholesale sheet (by name), newest first.
function List() {
  const [q, setQ] = useState('');
  const [sort, setSort] = useState('recent');
  const dq = useDebouncedValue(q, 250);
  const { data, error, loading } = useApi('/wholesale/customers', { q: dq.trim(), sort });
  return (
    <div className="page">
      <div className="filters" style={{ justifyContent: 'space-between' }}>
        <h1 style={{ margin: 0 }}>Customers</h1>
        <SyncBar />
      </div>
      <p className="lede">Every name from the Wholesale sheet is stored here the first time it appears, with its phone numbers, how many orders it has and what they add up to.</p>
      <div className="filters">
        <input type="search" placeholder="Search name or phone" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search customers" />
        <select value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort">
          <option value="recent">Latest order first</option><option value="amount">Biggest value first</option><option value="name">Name A–Z</option>
        </select>
        <span className="grow" />
        {data && <span className="muted">{data.customers.length}{dq ? ` of ${data.total}` : ''} {data.total === 1 ? 'customer' : 'customers'}</span>}
      </div>
      <Loading error={error} loading={loading}>
        {data && data.customers.length === 0 ? <div className="banner">{dq ? 'No customer matches that.' : 'No customers yet. They appear after the first sheet check.'}</div> : data && (
          <div className="tablewrap"><table>
            <thead><tr><th>Name</th><th>Phone</th><th className="num">Orders</th><th className="num">Value</th><th>Last status</th></tr></thead>
            <tbody>{data.customers.map((c) => (
              <tr key={c.key}>
                <td><Link to={`/orders/customers/${encodeURIComponent(c.key)}`}>{c.name}</Link></td>
                <td>{phoneText(c.phones) || <span className="muted">—</span>}</td>
                <td className="num">{int(c.orders)}</td><td className="num">{inr(c.totalAmount)}</td>
                <td>{c.lastStatus || <span className="muted">New</span>}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </Loading>
    </div>
  );
}

// One customer: contact, totals and every order.
function Detail({ keyName }) {
  const { data, error, loading } = useApi(`/wholesale/customers/${encodeURIComponent(keyName)}`);
  return (
    <div className="page">
      <p style={{ margin: '0 0 8px' }}><Link to="/orders/customers">← All customers</Link></p>
      <Loading error={error} loading={loading}>
        {data && (
          <>
            <h1 style={{ marginTop: 0 }}>{data.customer.name}</h1>
            <p className="lede">{phoneText(data.customer.phones) || 'No phone number in the sheet'} · {int(data.customer.orders)} {data.customer.orders === 1 ? 'order' : 'orders'} · {inr(data.customer.totalAmount)}</p>
            <div className="tablewrap"><table>
              <thead><tr><th>Order</th><th className="num">Amount</th><th>Status</th><th>AWB</th><th>PI</th><th>Address</th><th>Feedback</th></tr></thead>
              <tbody>{data.orders.map((o) => (
                <tr key={o.sheetRow}>
                  <td>{o.orderName}{o.ref ? <div className="muted" style={{ fontSize: 12 }}>{o.ref}</div> : null}</td>
                  <td className="num">{inr(o.amount)}{o.amountText && String(o.amountText).trim() !== String(o.amount) ? <div className="muted" style={{ fontSize: 12 }}>{o.amountText}</div> : null}</td>
                  <td><StatusPill status={o.status} /></td>
                  <td>{o.awb || <span className="muted">—</span>}</td>
                  <td><PiCell value={o.piLink} /></td>
                  <td style={{ whiteSpace: 'normal', minWidth: 220, maxWidth: 360 }}>{o.address || <span className="muted">—</span>}{o.pincode ? ` · ${o.pincode}` : ''}</td>
                  <td style={{ whiteSpace: 'normal', minWidth: 200, maxWidth: 360 }}>{o.feedback || <span className="muted">—</span>}</td>
                </tr>
              ))}</tbody>
            </table></div>
          </>
        )}
      </Loading>
    </div>
  );
}

export default function WholesaleCustomers() {
  const { key } = useParams();
  return key ? <Detail keyName={key} /> : <List />;
}
