// Cancelled-orders sweep (last N days, default 7):
//   LOW Shiprocket RTO risk  -> brought back to the Dispatch queue (Generate label).
//   everything else          -> stays cancelled, and is cancelled in Shiprocket and Shopify too (so all three systems agree).
// NOT touched (stay cancelled, nothing sent anywhere): cancelled in Shopify by someone else, partial-payment originals ("replaced by -C"), orders with no risk level.
// A low-risk order the CUSTOMER turned down (reason in KEEP_REASONS below) is NOT brought back: it is cancelled everywhere like the rest.
// A low-risk order that is already cancelled in Shiprocket or Shopify CANNOT be reopened by this app (Shopify cancels are final): it is still brought
// back here but flagged "NEEDS RE-CREATE" so the team re-creates it in Shopify / Shiprocket.
// Safe to run again and again: a restored order leaves the Cancelled stage, and a cancel that already happened comes back as "already".
//
// Three ways to run it:
//   * weekly by itself on the server    RECANCEL_SWEEP=1 (+ RECANCEL_SWEEP_LIVE=1 to apply; without it the weekly run is a dry run that only reports)
//   * from the desk API                 POST /api/orders/desk/recancel-sweep   (admins only)  { live, days }
//   * by hand                           node recancel-sweep.mjs [--live] [--days 7] [--limit 20] [--only 3427,3446]
//
// Server settings (all optional):
//   RECANCEL_SWEEP=1                    switch the weekly run on (default: off)
//   RECANCEL_SWEEP_LIVE=1               apply the changes (default: dry run, report only)
//   RECANCEL_SWEEP_DAY=1                0 = Sunday ... 6 = Saturday (default 1, Monday), India time
//   RECANCEL_SWEEP_HOUR=12              0-23, India time (default 12)
//   RECANCEL_SWEEP_KEEP_REASONS=...     comma list of cancel reasons that are never brought back; "-" = bring back every low-risk order
//   SWEEP_SLACK_WEBHOOK_URL             optional: the summary of a live run is posted here; unset = server log only

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let running = false;

const DEFAULT_KEEP_REASONS = ['customer not interested', 'ordered by mistake', 'wrong number / fake order', 'duplicate order'];
function keepReasons() {
  const raw = process.env.RECANCEL_SWEEP_KEEP_REASONS;
  if (raw === undefined) return DEFAULT_KEEP_REASONS;
  if (raw.trim() === '-') return [];
  return raw.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
}

function realDeps() {
  const { DeskOrder, ShopifyOrder } = require('../models');
  return { DeskOrder, ShopifyOrder, svc: require('./deskService'), SR: require('./shiprocketClient') };
}

const isRunning = () => running;

// opts: { live, days, limit, only: [orderIds], sleepMs, keepReasons, onStart(total), onLine(text) }.  inject: the four helpers (tests pass fakes).
async function run(opts = {}, inject = null) {
  const live = opts.live === true;
  const days = Math.min(60, Math.max(1, Number(opts.days) || 7));
  const limit = Number(opts.limit) || 0;
  const only = Array.isArray(opts.only) ? opts.only : [];
  const pause = opts.sleepMs !== undefined ? opts.sleepMs : (live ? 500 : 0);
  const keep = opts.keepReasons || keepReasons();
  const onStart = opts.onStart || (() => {});
  const lines = [];
  const say = (s) => { lines.push(s); if (opts.onLine) opts.onLine(s); };
  if (running) throw Object.assign(new Error('A sweep is already running'), { status: 409 });
  running = true;
  try {
    const { DeskOrder, ShopifyOrder, svc, SR } = inject || realDeps();
    const since = new Date(Date.now() - days * 864e5);
    let q = DeskOrder.find({ stage: 'cancelled', 'cancel.refunded': { $ne: true }, 'cancel.at': { $gte: since }, ...(only.length ? { orderId: { $in: only } } : {}) }).select('orderId cancel rtoRisk').sort({ 'cancel.at': 1 }).lean();
    if (limit) q = q.limit(limit);
    const orders = await q;
    onStart(orders.length);

    const tally = {}; const recreate = []; const failed = [];
    const count = (k) => { tally[k] = (tally[k] || 0) + 1; };
    const cancelEverywhere = async (id, tag, why) => {
      say(`${tag}  keep cancelled (${why}) -> cancel in Shiprocket + Shopify`);
      if (live) { const r = await svc.propagateCancel(id); say(`        Shipway:${(r.shipway && r.shipway.state) || '-'}  Shiprocket:${r.shiprocket.state}  Shopify:${r.shopify.state}`); }
    };
    for (const d of orders) {
      const c = d.cancel || {};
      const risk = d.rtoRisk && d.rtoRisk.level;
      const tag = `#${d.orderId}`;
      try {
        if (c.byName === 'Shopify' || c.replaced) { say(`${tag}  keep cancelled (${c.replaced ? 'partial-payment original' : 'cancelled in Shopify by someone else'})`); count('keep_special'); continue; }
        if (risk === 'low' && keep.includes(String(c.reason || '').trim().toLowerCase())) {
          await cancelEverywhere(d.orderId, tag, `low risk, but the customer turned it down: ${c.reason}`); count('stay_cancelled_declined');
        } else if (risk === 'low') {
          const so = await ShopifyOrder.findOne({ orderId: d.orderId }).select('cancelledAt').lean();
          let srCancelled = false; let srNote = '';
          if (SR.isConfigured()) { try { const f = await SR.getOrderShipment(d.orderId); if (f.found) srCancelled = /cancel/i.test(String(f.response.order.status || '')); else srNote = 'not in Shiprocket'; } catch (e) { srNote = `Shiprocket check failed: ${e.message}`; } }
          const shopCancelled = Boolean(so && so.cancelledAt);
          const needs = shopCancelled || srCancelled;
          say(`${tag}  LOW risk -> back to Dispatch${needs ? `  *** NEEDS RE-CREATE (${shopCancelled ? 'cancelled in Shopify' : ''}${shopCancelled && srCancelled ? ' + ' : ''}${srCancelled ? 'cancelled in Shiprocket' : ''}) ***` : ''}${srNote ? `  (${srNote})` : ''}`);
          if (live) await svc.restoreToDispatch(d.orderId, { id: 'system', name: 'System' }, 'low RTO risk' + (needs ? '; already cancelled in Shopify/Shiprocket: re-create it there' : ''));
          if (needs) recreate.push(d.orderId);
          count(needs ? 'back_needs_recreate' : 'back_to_dispatch');
        } else if (!risk) {
          // The risk level is filled in later by the Shiprocket sync. A Shopify cancel cannot be undone, so an order whose risk is not known yet is left alone; the next sweep looks at it again.
          say(`${tag}  left alone (risk not known yet: checked again at the next sweep)`); count('keep_unknown');
        } else {
          await cancelEverywhere(d.orderId, tag, `risk: ${risk}`); count('stay_cancelled');
        }
      } catch (e) {
        say(`${tag}  FAILED: ${e.message}`); count('failed'); failed.push({ orderId: d.orderId, error: e.message });
        if (e.code === 'auth') break; // Shopify / Shiprocket login problem: every next order would fail the same way
      }
      if (live && pause) await sleep(pause);
    }
    return { live, days, total: orders.length, tally, recreate, failed, lines };
  } finally { running = false; }
}

// One Slack message with the counts, and the order numbers somebody still has to re-create.
function summaryText(r) {
  const t = r.tally || {};
  const ids = (a) => (a.length > 40 ? `${a.slice(0, 40).map((n) => `#${n}`).join(', ')} +${a.length - 40} more` : a.map((n) => `#${n}`).join(', '));
  const out = [`*Cancelled-orders sweep* (${r.live ? 'LIVE' : 'DRY RUN: nothing changed'}, last ${r.days} days): ${r.total} orders`];
  out.push(`• Back to Dispatch, ready to ship: ${t.back_to_dispatch || 0}`);
  out.push(`• Back to Dispatch, must be re-created in Shopify/Shiprocket first: ${t.back_needs_recreate || 0}${r.recreate.length ? `\n   ${ids(r.recreate)}` : ''}`);
  out.push(`• Kept cancelled, cancelled in Shiprocket + Shopify: ${(t.stay_cancelled || 0) + (t.stay_cancelled_declined || 0)}`);
  out.push(`• Left alone (Shopify-side or partial-payment cancels): ${t.keep_special || 0}`);
  if (t.keep_unknown) out.push(`• Risk not known yet, left alone for now: ${t.keep_unknown}`);
  if (t.failed) out.push(`• *Failed: ${t.failed}*  ${ids(r.failed.map((f) => f.orderId))}`);
  if (!r.live) out.push('Dry run only. Set RECANCEL_SWEEP_LIVE=1 on the server to apply.');
  return out.join('\n');
}
async function notify(text) {
  const url = process.env.SWEEP_SLACK_WEBHOOK_URL; // its own channel only; never the help-ticket webhook
  if (!url) return false;
  try { const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }), signal: AbortSignal.timeout(10000) }); return res.ok; }
  catch (e) { console.warn('[sweep] Slack post failed:', e.message); return false; }
}

// Run once, log it, post it. Never throws (it runs inside a timer).
async function runAndReport(opts) {
  try {
    const r = await run(opts);
    console.log(`[sweep] ${r.live ? 'live' : 'dry run'}: ${r.total} orders`, r.tally);
    if (r.live && r.total > 0) await notify(summaryText(r)); // dry runs and empty runs are only logged, not posted
    return r;
  } catch (e) {
    console.warn('[sweep] failed:', e.message);
    if (e.status !== 409) await notify(`*Cancelled-orders sweep FAILED:* ${e.message}`);
    return null;
  }
}

// Weekly timer. Off unless RECANCEL_SWEEP=1. Checks every 5 minutes whether it is the chosen day and hour in India time.
function start() {
  if (process.env.RECANCEL_SWEEP !== '1') return;
  const num = (v, d, lo, hi) => { const n = Number(v); return Number.isInteger(n) && n >= lo && n <= hi ? n : d; };
  const day = num(process.env.RECANCEL_SWEEP_DAY, 1, 0, 6);
  const hour = num(process.env.RECANCEL_SWEEP_HOUR, 12, 0, 23);
  const live = process.env.RECANCEL_SWEEP_LIVE === '1';
  let lastDone = '';
  const tick = () => {
    const ist = new Date(Date.now() + 330 * 60000); // India time = UTC + 5:30
    if (ist.getUTCDay() !== day || ist.getUTCHours() !== hour) return;
    const key = ist.toISOString().slice(0, 10);
    if (key === lastDone) return; // once per day, even though the timer fires 12 times in that hour
    lastDone = key;
    runAndReport({ live });
  };
  setInterval(tick, 5 * 60 * 1000);
  console.log(`[sweep] weekly cancelled-orders sweep is on: day ${day}, ${hour}:00 India time, ${live ? 'LIVE' : 'dry run (report only)'}`);
}

module.exports = { run, runAndReport, summaryText, notify, start, isRunning, keepReasons, DEFAULT_KEEP_REASONS };
