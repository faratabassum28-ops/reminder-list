import { useState } from 'react';
import { api } from '../api';
import { inr } from '../util';
import { Loading, ErrorBox, Empty } from '../components/ui';
import { useToast } from '../ui-context';

const LABEL = { would_fix: 'Will fix', fixed: 'Fixed', skipped: 'Skipped', manual: 'Needs a look', failed: 'Failed' };

export default function EqualisePage() {
  const toast = useToast();
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState(null);
  const [custom, setCustom] = useState(false);

  const check = async () => {
    setBusy('check'); setError(null);
    try { setData(await api.get(`/maintenance/equalise${custom ? '?include_custom=1' : ''}`)); } catch (e) { setError(e); } finally { setBusy(''); }
  };
  const apply = async () => {
    const n = data ? data.tally.fix : 0;
    if (!window.confirm(`Even out the unpaid EMIs for ${n} student(s)? Each change is saved in the student's history. Take a backup first if you have not.`)) return;
    setBusy('apply'); setError(null);
    try { const r = await api.post('/maintenance/equalise', { include_custom: custom }); setData(r); toast.push(`Done: ${r.tally.fix} fixed, ${r.tally.failed} failed`); } catch (e) { setError(e); } finally { setBusy(''); }
  };

  const fixable = data && !data.applied && data.tally.fix > 0;
  return (
    <>
      <div className="page-head"><div><h1>Even out unpaid EMIs</h1>
        <div className="emi-muted">Finds students (SUPER, 10-EMI plan) where one EMI is heavier than the rest, for example EMI 4 = ₹17,714 while EMIs 5-10 = ₹15,131, and spreads the unpaid amount equally. Paid EMIs, due dates and each student's total never change.</div></div></div>

      <div className="card" style={{ padding: 16, display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
        <button className="primary" onClick={check} disabled={!!busy}>{busy === 'check' ? 'Checking…' : data ? 'Check again' : 'Check (changes nothing)'}</button>
        {fixable && <button onClick={apply} disabled={!!busy}>{busy === 'apply' ? 'Applying…' : `Fix ${data.tally.fix} student(s)`}</button>}
        <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}><input type="checkbox" checked={custom} onChange={(e) => { setCustom(e.target.checked); setData(null); }} />Also include plans an admin restructured by hand</label>
      </div>

      {error && <ErrorBox error={error} onRetry={check} />}
      {busy === 'check' && !data && <Loading />}
      {data && (
        <>
          <div className="emi-muted" style={{ margin: '12px 0' }}>
            {data.applied ? 'Applied. ' : 'Preview only, nothing has been changed. '}
            Already even: {data.tally.ok} · {data.applied ? 'Fixed' : 'To fix'}: {data.tally.fix} · Skipped (hand-restructured): {data.tally.custom} · Needs a look: {data.tally.manual} · Failed: {data.tally.failed}
          </div>
          {!data.rows.length ? <Empty>Every plan is already even.</Empty> : (
            <div className="table-wrap"><table>
              <thead><tr><th>Student</th><th>Batch</th><th>Result</th><th>What changes</th></tr></thead>
              <tbody>{data.rows.map((r) => (
                <tr key={r.enrollment}>
                  <td>{r.student}</td><td>{r.program} · {r.batch}</td><td>{LABEL[r.result] || r.result}</td>
                  <td>{r.detail && <div>{r.detail}</div>}{(r.changes || []).map((c) => <div key={c.emi_number}>EMI {c.emi_number}: {inr(c.from)} → {inr(c.to)}</div>)}</td>
                </tr>))}</tbody>
            </table></div>
          )}
        </>
      )}
    </>
  );
}
