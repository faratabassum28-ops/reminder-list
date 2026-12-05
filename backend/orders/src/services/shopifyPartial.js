// Pushes a partial payment taken in this app to Shopify, so the Shopify order shows "Partially paid", the amount paid and the balance still due.
//   1. a manual payment for the amount is recorded on the order (Shopify then works out the outstanding balance itself)
//   2. a note line says "Partial payment: Rs X paid, Rs Y to collect"
//   3. the order keeps the "team-partial-pay" tag (added by deskService.tagShopify)
// Safe to run again and again: it first asks Shopify how much it already holds as paid and only records the difference.
// Never throws into the team's action; failures are saved on the order and retried by retryPending() on every refresh.
// Needs write_orders in SHOPIFY_SCOPES (re-approve the app once after adding it).
const { DeskOrder, ShopifyOrder, OrderFlow } = require('../models');

const NOTE_MARK = 'Partial payment (Reminder Hub):';
const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;
const fmt = (n) => `Rs ${r2(n).toLocaleString('en-IN')}`;

function enabled() {
  const SC = require('./shopifyClient'); const cfg = require('../config');
  return SC.isConfigured() && /(^|,)write_orders(,|$)/.test(cfg.shopify.scopes);
}

// Tell Shiprocket to collect only the balance on delivery. Never throws: a Shiprocket problem must not undo the Shopify update.
async function toShiprocket(orderId, orderTotal, paid, phone = '') {
  try {
    const SR = require('./shiprocketClient');
    if (!SR.isConfigured()) return { skipped: 'Shiprocket login not set up' };
    const r = await SR.setCodBalance(orderId, { orderTotal, paid, phone });
    if (r.skipped && r.skipped !== 'off') console.warn(`[partial] Shiprocket for #${orderId}: ${r.skipped}`);
    return r;
  } catch (e) { console.warn(`[partial] Shiprocket update for #${orderId} failed:`, e.message); return { error: e.message }; }
}

// Core: make Shopify's paid amount for this order equal `amount` (never lower it, never above the order total).
async function push(orderId, amount, byName = '') {
  const SC = require('./shopifyClient');
  const so = await ShopifyOrder.findOne({ orderId }).select('shopifyId customer address').lean();
  if (!so || !so.shopifyId) throw new Error('the order has no Shopify id yet');
  const want = r2(amount);
  if (!(want > 0)) throw new Error('no partial amount to send');
  const st = await SC.getPayState(so.shopifyId);
  if (st.cancelled) throw new Error('the order is cancelled in Shopify');
  let received = st.received; let outstanding = st.outstanding; let status = st.status; let recorded = 0; let mode = 'payment';
  const add = r2(Math.min(want - received, outstanding));
  if (add > 0.009) {
    try {
      const r = await SC.recordManualPayment(so.shopifyId, add, { currencyCode: st.currency, method: 'Partial payment (website)' });
      received = Number(r.paid); outstanding = Number(r.balance); status = r.status; recorded = add;
    } catch (e) {
      // Shopify only lets Shopify Plus stores record a payment of a chosen amount. Other stores: show it in the order note instead.
      if (!/Shopify Plus|Access denied for orderCreateManualPayment|mark_orders_as_paid/i.test(e.message)) throw e;
      mode = 'note'; received = Math.max(received, want); outstanding = r2(Math.max(0, st.total - received));
    }
  }
  const remaining = r2(outstanding);
  if (mode === 'note') { try { await SC.setTeamTag(so.shopifyId, `partial-paid-${Math.round(received)}`, []); } catch (e) { console.warn(`[partial] tag for #${orderId}:`, e.message); } }
  const line = `${NOTE_MARK} ${fmt(received)} paid${byName ? ` (taken by ${byName})` : ''}, ${fmt(remaining)} to collect on delivery.`;
  const kept = String(st.note || '').split('\n').filter((l) => !l.startsWith(NOTE_MARK));
  const nextNote = [...kept, line].join('\n').trim();
  if (nextNote !== String(st.note || '').trim()) await SC.setOrderNote(so.shopifyId, nextNote);
  await ShopifyOrder.updateOne({ orderId }, { $set: mode === 'note' ? { note: nextNote } : { financialStatus: status, note: nextNote } }).catch(() => {});
  const sr = await toShiprocket(orderId, st.total, received, (so.address && so.address.phone) || (so.customer && so.customer.phone) || '');
  return { paid: r2(received), remaining, status: mode === 'note' ? 'NOTE_ONLY' : status, recorded, mode, shiprocket: sr };
}

// Desk order: push, then remember the result (or the error) on the order and in its history.
async function syncDesk(orderId) {
  const log = (action, label) => DeskOrder.updateOne({ orderId }, { $push: { log: { at: new Date(), by: 'System', action, stage: '', fu: '', label } } }).catch(() => {});
  try {
    if (!enabled()) return { skipped: 'write_orders is not enabled' };
    const d = await DeskOrder.findOne({ orderId }).select('partial stage').lean();
    if (!d || !(d.partial && d.partial.amount > 0)) return { skipped: 'no partial payment' };
    if (d.stage === 'cancelled') return { skipped: 'cancelled' };
    const r = await push(orderId, d.partial.amount, d.partial.byName);
    await DeskOrder.updateOne({ orderId }, { $set: { 'partial.shopify': { paid: r.paid, remaining: r.remaining, status: r.status, at: new Date(), error: '' } } });
    if (r.recorded > 0 || r.mode === 'note') await log('shopify_partial', r.mode === 'note' ? `Shopify order note updated: ${fmt(r.paid)} paid, ${fmt(r.remaining)} remaining (this store cannot record a partial payment, so it is written in the note)` : `Shopify updated: ${fmt(r.paid)} paid, ${fmt(r.remaining)} remaining`);
    const sr = r.shiprocket;
    if (sr && !(sr.skipped === 'off')) await log('shiprocket_partial', sr.error ? `Shiprocket NOT updated: ${sr.error}` : sr.dry ? `Shiprocket dry run: COD would change from Rs ${sr.currentCod} to Rs ${sr.wantCod} (nothing sent)` : sr.manual ? `Shiprocket: AWB already made, change the COD amount to Rs ${sr.wantCod} in Shiprocket by hand` : sr.skipped ? `Shiprocket not changed: ${sr.skipped}` : sr.unchanged ? `Shiprocket COD already Rs ${sr.cod}` : `Shiprocket COD changed from Rs ${sr.was} to Rs ${sr.cod}`);
    return { ok: true, ...r };
  } catch (e) {
    console.warn(`[partial] Shopify update for #${orderId} failed:`, e.message);
    await DeskOrder.updateOne({ orderId }, { $set: { 'partial.shopify.error': String(e.message).slice(0, 300), 'partial.shopify.at': new Date() } }).catch(() => {});
    await log('shopify_partial_failed', `Shopify NOT updated with the partial payment: ${e.message}`);
    return { error: e.message };
  }
}

// Confirm Queue flow (OrderFlow.partial): same push, state kept on the flow row.
async function syncFlow(orderId) {
  try {
    if (!enabled()) return { skipped: 'write_orders is not enabled' };
    const f = await OrderFlow.findOne({ orderId }).select('partial confirmStatus').lean();
    if (!f || f.confirmStatus !== 'partial_pay' || !(f.partial && f.partial.amount > 0)) return { skipped: 'no partial payment' };
    const r = await push(orderId, f.partial.amount, f.partial.byName);
    await OrderFlow.updateOne({ orderId }, { $set: { 'partial.shopifyAt': new Date(), 'partial.shopifyError': '' } });
    return { ok: true, ...r };
  } catch (e) {
    console.warn(`[partial] Shopify update (flow) for #${orderId} failed:`, e.message);
    await OrderFlow.updateOne({ orderId }, { $set: { 'partial.shopifyError': String(e.message).slice(0, 300) } }).catch(() => {});
    return { error: e.message };
  }
}

// Every partial-paid order that Shopify has not been told about yet (or whose last try failed). Used by the Backfill button and each refresh.
async function retryPending({ limit = 500 } = {}) {
  if (!enabled()) return { enabled: false, tried: 0, done: 0, failed: 0 };
  const desk = await DeskOrder.find({ 'partial.amount': { $gt: 0 }, stage: { $ne: 'cancelled' }, $or: [{ 'partial.shopify.at': null }, { 'partial.shopify.at': { $exists: false } }, { 'partial.shopify.error': { $nin: [null, ''] } }] }).select('orderId').limit(limit).lean();
  const seen = new Set(desk.map((d) => d.orderId));
  const flow = await OrderFlow.find({ confirmStatus: 'partial_pay', 'partial.amount': { $gt: 0 }, $or: [{ 'partial.shopifyAt': null }, { 'partial.shopifyAt': { $exists: false } }, { 'partial.shopifyError': { $nin: [null, ''] } }] }).select('orderId').limit(limit).lean();
  let done = 0; let failed = 0; const errors = [];
  for (const id of seen) { const r = await syncDesk(id); if (r.ok) done++; else if (r.error) { failed++; errors.push({ orderId: id, error: r.error }); } }
  for (const f of flow) { if (seen.has(f.orderId)) continue; const r = await syncFlow(f.orderId); if (r.ok) done++; else if (r.error) { failed++; errors.push({ orderId: f.orderId, error: r.error }); } }
  return { enabled: true, tried: seen.size + flow.length, done, failed, errors: errors.slice(0, 20) };
}

module.exports = { enabled, push, syncDesk, syncFlow, retryPending, NOTE_MARK };
