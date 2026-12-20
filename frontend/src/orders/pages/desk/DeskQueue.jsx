import React, { useEffect, useMemo, useState } from 'react';
import { api, useApi } from '../../api.js';
import { Loading } from '../../components.jsx';
import { int } from '../../format.js';
import { useToast } from '../../deskUi.jsx';
import { useAutoRefresh } from '../../flowUi.js';
import { can, useStaff } from '../../staff.jsx';
import { Empty, GhostCard, Info, OrderDrawer, QueueCard, UpdateStatusSheet, WhoFilter, notifyDesk, peopleFor, useAssign, useClock, useDebounced, useDeskConfig, useLabels, useTeam, useUrlSearch, useVanishNotes } from './shared.jsx';
import { Avatars } from './deskKit.jsx';
import { BulkBar, QueueBar } from './deskBars.jsx';

// Confirm queue (FU1 | FU2 | FU3) and Pending orders (Day 1 | Day 2 | Day 3) as boards, laid out like the Dispatch queue:
// one column per follow-up with its own timing, count and (when switched on) its own team.
function CallBoard({ kind }) {
  const { user } = useStaff();
  const { L, fu } = useLabels();
  const actor = can(user, 'confirmation');
  const isAdmin = user.role === 'admin';
  const conf = useDeskConfig();
  const team = useTeam();
  const [q, setQ] = useUrlSearch(() => setWho('')); const qd = useDebounced(q);
  const [who, setWho] = useState('');
  const { data, error, loading, reload } = useApi(`/desk/board/${kind}`, { q: qd, assignee: who });
  useAutoRefresh(reload, 20);
  useEffect(() => { const on = () => reload(); window.addEventListener('desk-refresh', on); return () => window.removeEventListener('desk-refresh', on); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const { now, offset } = useClock(data && data.now);
  const [sheet, setSheet] = useState(null); const [open, setOpen] = useState(null);
  const [picked, setPicked] = useState([]); const [bulkTo, setBulkTo] = useState(''); const [busy, setBusy] = useState(false);
  const [toast, show] = useToast();
  const assign = useAssign({ reload, show });
  const people = peopleFor(team, kind);
  const counts = data && data.counts[kind];
  const names = kind === 'confirm' ? ['FU1', 'FU2', 'FU3'] : ['Day 1', 'Day 2', 'Day 3'];
  const hours = conf ? (kind === 'confirm' ? conf.confirmHours : conf.pendingHours) : null;
  const whenFull = (i) => {
    if (!hours) return '';
    const h = hours[i]; const first = i === 0;
    if (kind === 'confirm' && first) return h === 0 ? 'Due when the order arrives' : `Due ${h} h after the order`;
    if (first) return h === 0 ? 'Due as soon as it moves here' : `Due ${h} h after it moved here`;
    return h === 0 ? 'Due right after a no-answer' : `Due ${h} h after a no-answer`;
  };
  const whenShort = (i) => {
    if (!hours) return '';
    const h = hours[i]; const first = i === 0;
    if (first) return h === 0 ? (kind === 'confirm' ? 'due on arrival' : 'due straight away') : `due ${h} h after ${kind === 'confirm' ? 'order' : 'move'}`;
    return h === 0 ? 'due after a no-answer' : `due ${h} h after no-answer`;
  };
  const hint = (i) => (i < 2 ? `Call the customer, then press ${L('btnUpdate')}.` : kind === 'confirm' ? `A ${L('actDnp')} here moves the order to ${L('tabPending')}.` : `A ${L('actDnp')} here moves the order to ${L('tabCancelq')} for a final decision.`);
  const modeOf = (i) => (data && data.assign ? data.assign.modes[`${kind}${i + 1}`] : 'off');
  const anyAssign = data && Object.values(data.assign.modes).some((m) => m !== 'off');
  const all = useMemo(() => (data ? [1, 2, 3].flatMap((n) => data.columns[n]) : []), [data]);
  const dueNow = all.filter((o) => o.dueAt && new Date(o.dueAt).getTime() <= now + offset).length;
  const pick = (id) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  useEffect(() => { setPicked((p) => p.filter((id) => all.some((o) => o.orderId === id))); }, [data]); // eslint-disable-line react-hooks/exhaustive-deps
  const applyBulk = async (userId) => {
    setBusy(true);
    try {
      const r = await api.post('/desk/assign/bulk', { orderIds: picked, userId: userId || null });
      notifyDesk(); show(r.failed.length ? `${r.done} updated, ${r.failed.length} could not be changed.` : `${r.done} order${r.done === 1 ? '' : 's'} updated.`, r.failed.length ? 'err' : 'ok');
      setPicked([]); reload();
    } catch (e) { show(e.message, 'err'); } finally { setBusy(false); }
  };
  const overdue = all.filter((o) => o.dueAt && new Date(o.dueAt).getTime() < now + offset - (o.stage === 'pending' ? 6 : 2) * 3600e3).length;
  const [openEmpty, setOpenEmpty] = useState({}); // a thin empty column the person chose to open
  const vn = useVanishNotes(data && data.columns, { scope: `${qd}|${who}`, colLabel: (n) => fu(names[n - 1]) });
  const ghostIn = (col) => vn.ghosts.some((g) => g.col === col);
  // every empty column folds to a thin strip (Confirm keeps FU1 open: that is where new orders arrive)
  const emptyCol = (i) => (kind === 'pending' || i > 0) && !q && !who && (data.columns[i + 1] || []).length === 0 && !ghostIn(i + 1) && !openEmpty[i];
  const trackCols = data ? names.map((_, i) => (emptyCol(i) ? '44px' : 'minmax(0, 1fr)')).join(' ') : undefined;

  return (
    <section>
      <QueueBar
        stats={counts ? [[int(counts.total), kind === 'confirm' ? 'in queue' : 'in pending'], [int(counts.due), 'due now', counts.due ? 'warn' : ''], [int(overdue), 'overdue', overdue ? 'bad' : '']] : []}
        q={q} setQ={setQ}
        who={<WhoFilter value={who} onChange={setWho} people={isAdmin ? people : []} show={!!anyAssign || !!who} />}
        info={<span>{kind === 'confirm' ? `New Shopify orders land in ${fu('FU1')}. ${L('actDnp')} moves an order to the next column; each column has its own timing.` : 'Orders land here after three unanswered confirm calls. Each follow-up is counted in hours from the previous no-answer.'}</span>}
      >
      </QueueBar>
      {isAdmin && picked.length > 0 && <BulkBar count={picked.length} people={people} busy={busy} onAssign={applyBulk} onUnassign={() => applyBulk('')} onClear={() => setPicked([])} />}
      <Loading error={error} loading={loading && !data}>
        {data && (
          <div className="dq-board" style={{ gridTemplateColumns: trackCols }}>
            {names.map((canon, i) => {
              const items = data.columns[i + 1] || [];
              const mode = modeOf(i);
              const due = counts ? counts.dueFu[i] : 0;
              const total = counts ? counts.fu[i] : items.length;
              if (emptyCol(i)) {
                return (
                  <button key={canon} type="button" className="dq-col dq-strip" onClick={() => setOpenEmpty((m) => ({ ...m, [i]: true }))} title={`${fu(canon)} is empty. Open it.`} aria-label={`${fu(canon)}, empty. Open it.`}>
                    <span>{fu(canon)} · 0</span>
                  </button>
                );
              }
              return (
                <div key={canon} className={`dq-col ${kind === 'confirm' ? `fu${i + 1}` : 'pend'}`}>
                  <div className="dq-colhead ch">
                    <h2>{fu(canon)}</h2>
                    <span className={`sd-count ${due ? 'hot' : ''}`} title={due ? `${due} due now` : ''}>{total}</span>
                    <span className="ch-rule">{whenShort(i)}</span>
                    <Info label={`About ${fu(canon)}`}>
                      <span><b>When:</b> {whenFull(i)}</span>
                      <span><b>What to do:</b> {hint(i)}</span>
                      {mode !== 'off' && <span><b>Orders:</b> {mode === 'auto' ? 'Shared out automatically' : 'Assigned by an admin'}</span>}
                    </Info>
                    {mode !== 'off' && <Avatars items={items} />}
                  </div>
                  <div className="dq-cards">
                    {items.length === 0 && !ghostIn(i + 1)
                      ? <Empty title="Nothing here">{q || who ? 'No orders match this.' : i === 0 && kind === 'confirm' ? 'New Shopify orders appear here by themselves.' : 'Cards arrive here after a no-answer in the column before.'}</Empty>
                      : (() => {
                        const nodes = items.map((o) => <QueueCard key={o.orderId} o={o} now={now} offset={offset} canAct={actor} onUpdate={setSheet} onOpen={setOpen}
                          assign={mode !== 'off' ? { mode, isAdmin, me: user.id, people, onAssign: assign } : null}
                          picked={isAdmin && mode !== 'off' ? picked.includes(o.orderId) : null} onPick={isAdmin && mode !== 'off' ? pick : null} />);
                        vn.ghosts.filter((g) => g.col === i + 1).forEach((g) => nodes.splice(Math.min(g.i, nodes.length), 0, <GhostCard key={`ghost-${g.id}`} g={g} now={now} offset={offset} />));
                        return nodes;
                      })()}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Loading>
      {sheet && <UpdateStatusSheet order={sheet} conf={conf} now={now} offset={offset} show={show} onClose={() => setSheet(null)} onDone={() => { setSheet(null); reload(); }} />}
      {open && <OrderDrawer orderId={open} onClose={() => setOpen(null)} />}
      {toast}
    </section>
  );
}
export const ConfirmQueue = () => <CallBoard kind="confirm" />;
export const PendingQueue = () => <CallBoard kind="pending" />;
