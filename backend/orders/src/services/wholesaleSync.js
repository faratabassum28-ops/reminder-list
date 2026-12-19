// Wholesale workspace: reads the Wholesale Google Sheet and keeps three things in step with it.
//   1. WholesaleOrder    every order row (also the ones already dispatched or delivered), keyed by sheet row
//   2. WholesaleCustomer the customer NAMES, stored the first time they appear and kept up to date (orders, amount, phones)
//   3. Dispatch queue    every open, complete row gets a desk order at the first Dispatch step (Generate label); from there the
//                        packing team works it through the same 4 steps as a Shopify order. Nothing here ever writes to the sheet.
const cfg = require('../config');
const { WholesaleOrder, WholesaleCustomer, ShopifyOrder, DeskOrder, Setting } = require('../models');
const W = require('../lib/wholesale');
const { getSheetConfig } = require('./sheetConfig');
const { fetchWholesaleRows } = require('./sources');

const state = { running: null, lastAutoAt: null };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const httpErr = (status, message) => Object.assign(new Error(message), { status });

async function saveStatus(value) { await Setting.findOneAndUpdate({ key: 'wholesale.sync' }, { key: 'wholesale.sync', value }, { upsert: true }); }
async function getStatus() { const s = await Setting.findOne({ key: 'wholesale.sync' }).lean(); return (s && s.value) || null; }

// Pure-ish core: applies parsed entries to the database. Exported for tests with fake models.
async function apply(entries, { now = new Date(), models = { WholesaleOrder, WholesaleCustomer, ShopifyOrder, DeskOrder }, autoAssign = null, advance = null } = {}) {
  const { WholesaleOrder: WO, WholesaleCustomer: WC, ShopifyOrder: SO, DeskOrder: DO } = models;
  const seen = new Set(entries.map((e) => e.sheetRow));
  const before = new Map((await WO.find({}).select('sheetRow queued').lean()).map((o) => [o.sheetRow, o]));
  const deskHave = new Set((await DO.find({ orderId: { $in: entries.map((e) => e.sheetRow) } }).select('orderId').lean()).map((d) => d.orderId));

  // 1. every order row
  if (entries.length) {
    await WO.bulkWrite(entries.map((e) => {
      const { queueable, ...doc } = e; // eslint-disable-line no-unused-vars
      return { updateOne: { filter: { sheetRow: e.sheetRow }, update: { $set: { ...doc, syncedAt: now, removed: false }, $setOnInsert: { firstSeenAt: now, queued: false } }, upsert: true } };
    }), { ordered: false });
  }
  const gone = [...before.keys()].filter((r) => !seen.has(r));
  if (gone.length) await WO.updateMany({ sheetRow: { $in: gone } }, { $set: { removed: true } });

  // 2. customers: one document per name, totals recomputed from the orders so they can never drift
  const per = new Map();
  for (const e of entries) {
    const c = per.get(e.customerKey) || { key: e.customerKey, name: e.name, phones: new Set(), orders: 0, totalAmount: 0, lastRow: 0, lastStatus: '' };
    c.orders += 1; c.totalAmount += e.amount || 0; if (e.phone) c.phones.add(e.phone);
    if (e.sheetRow >= c.lastRow) { c.lastRow = e.sheetRow; c.lastStatus = e.sheetStatus; }
    per.set(e.customerKey, c);
  }
  if (per.size) {
    await WC.bulkWrite([...per.values()].map((c) => ({
      updateOne: { filter: { key: c.key }, update: { $set: { phones: [...c.phones], orders: c.orders, totalAmount: Math.round(c.totalAmount * 100) / 100, lastRow: c.lastRow, lastStatus: c.lastStatus, updatedAt: now }, $setOnInsert: { name: c.name, firstSeenAt: now } }, upsert: true },
    })), { ordered: false });
  }

  // 3. Dispatch queue: open and complete rows that are not in it yet
  const fresh = W.toQueue(entries, deskHave);
  let added = 0;
  for (const e of fresh) {
    // The desk entry goes in FIRST, then the order's details: the desk's own background pull turns any order it finds without an entry into a
    // Shopify confirm-call order, so the entry must already be there when the details appear. Both writes are idempotent.
    const r = await DO.updateOne({ orderId: e.sheetRow }, { $setOnInsert: W.deskDoc(e, now) }, { upsert: true });
    await SO.updateOne({ orderId: e.sheetRow }, { $set: W.shopDoc(e, now) }, { upsert: true });
    if (r.upsertedCount || r.upsertedId) added++;
    await WO.updateOne({ sheetRow: e.sheetRow }, { $set: { queued: true, queuedAt: now } });
  }
  // details edited in the sheet while the order is still waiting in the queue: keep the card up to date
  const stillQueued = entries.filter((e) => e.queueable && deskHave.has(e.sheetRow));
  if (stillQueued.length) {
    const open = new Set((await DO.find({ orderId: { $in: stillQueued.map((e) => e.sheetRow) }, stage: 'dispatch' }).select('orderId').lean()).map((d) => d.orderId));
    for (const e of stillQueued.filter((x) => open.has(x.sheetRow))) {
      const d = W.shopDoc(e, now);
      await SO.updateOne({ orderId: e.sheetRow }, { $set: { customer: d.customer, address: d.address, total: d.total, subtotal: d.subtotal, note: d.note, itemsSummary: d.itemsSummary, items: d.items, updatedAt: now, syncedAt: now } });
    }
  }
  if (added && autoAssign) await Promise.resolve(autoAssign({ orderIds: fresh.map((e) => e.sheetRow) })).catch((e) => console.warn('[wholesale] auto-assign failed:', e.message));

  // 4. Rows the sheet already calls Dispatched / Delivered were manifested and picked up outside this app: any of them still waiting at Schedule pickup / Manifest moves on to Order packed.
  let advanced = 0;
  if (advance) {
    const outside = entries.filter((e) => e.statusKind === 'dispatched' || e.statusKind === 'delivered').map((e) => ({ orderId: e.sheetRow, awb: e.awb }));
    if (outside.length) {
      const r = await Promise.resolve(advance(outside)).catch((e) => { console.warn('[wholesale] could not move dispatched rows on:', e.message); return null; });
      if (r) { advanced = r.moved.length; if (r.skipped.length) console.log(`[wholesale] ${r.skipped.length} dispatched rows stay at Schedule pickup / Manifest: ${r.skipped.slice(0, 5).map((x) => `#${x.orderId} ${x.why}`).join('; ')}`); }
    }
  }
  return { rows: entries.length, customers: per.size, queuedNow: added, inSheet: entries.length, removed: gone.length, advanced };
}

async function syncFromSheet(trigger = 'manual') {
  if (state.running) throw httpErr(409, 'A sync is already running. Try again in a moment.');
  const sc = await getSheetConfig();
  if (sc.source === 'none') throw httpErr(400, 'No Wholesale sheet is connected. Set WHOLESALE_SHEET_ID on the server.');
  state.running = (async () => {
    const at = new Date();
    try {
      const rows = await fetchWholesaleRows(sc);
      const { entries, headerRow } = W.parseRows(rows);
      const desk = require('./deskService');
      const r = await apply(entries, { now: at, autoAssign: desk.autoAssign, advance: desk.advanceFromSheet });
      await saveStatus({ at, ok: true, trigger, ...r, headerRow });
      return { ok: true, ...r };
    } catch (e) {
      await saveStatus({ at, ok: false, trigger, error: e.message }).catch(() => {});
      throw e;
    }
  })();
  try { return await state.running; } finally { state.running = null; }
}

// External trigger (cron-job.org): skip when a good check happened a moment ago, so a pinger never hammers Google.
async function syncIfDue(trigger = 'cron') {
  const last = await getStatus();
  if (last && last.ok && Date.now() - new Date(last.at).getTime() < cfg.cronMinAgeMin * 60 * 1000) return { skipped: true, reason: `checked less than ${cfg.cronMinAgeMin} min ago` };
  return syncFromSheet(trigger);
}

// The sheet's Apps Script calls the webhook whenever a row changes: bursts are merged into one sync.
let soonTimer = null;
function requestSync(trigger = 'webhook', delayMs = 2000) {
  if (soonTimer) return;
  soonTimer = setTimeout(async () => {
    soonTimer = null;
    try { if (state.running) await state.running.catch(() => {}); await syncFromSheet(trigger); } catch (e) { console.warn('[wholesale] sync failed:', e.message); }
  }, delayMs);
}

function startAutoSync() {
  if (!cfg.syncIntervalMin) { console.log('[wholesale] auto sync is off (SYNC_INTERVAL_MIN=0)'); return; }
  const run = async () => {
    state.lastAutoAt = new Date();
    try { if ((await getSheetConfig()).source === 'none') return; const r = await syncFromSheet('auto'); console.log(`[wholesale] auto sync ok (${r.rows} rows, ${r.queuedNow} new in the Dispatch queue)`); }
    catch (e) { if (e.status !== 409) console.warn('[wholesale] auto sync failed:', e.message); }
  };
  setTimeout(run, 4000);
  setInterval(run, cfg.syncIntervalMin * 60 * 1000);
  console.log(`[wholesale] auto sync every ${cfg.syncIntervalMin} min`);
}

module.exports = { apply, syncFromSheet, syncIfDue, requestSync, startAutoSync, getStatus, state, sleep };
