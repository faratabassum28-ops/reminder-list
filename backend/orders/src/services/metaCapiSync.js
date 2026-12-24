// Sends delivered orders to Meta (Conversions API). Each order is sent once: MetaCapiLog remembers what Meta accepted.
const cfg = require('../config');
const { ShipwayShipment, ShopifyOrder, MetaCapiLog, Setting } = require('../models');
const { buildEvent, blocker, MAX_AGE_MS } = require('../lib/metaCapi');
const OK = require('../lib/orderKey');

const LAST_KEY = 'meta.last';
const BATCH = 500; // Meta allows up to 1,000 events per request
let running = false;

const isConfigured = () => !!(cfg.meta.pixelId && cfg.meta.accessToken);
const notConfigured = () => Object.assign(new Error('Meta is not set up yet. Add META_PIXEL_ID and META_CAPI_ACCESS_TOKEN on the server.'), { status: 400 });

async function post(events, testCode) {
  const url = `https://graph.facebook.com/${cfg.meta.apiVersion}/${encodeURIComponent(cfg.meta.pixelId)}/events`;
  const body = { data: events, access_token: cfg.meta.accessToken, ...(testCode ? { test_event_code: testCode } : {}) }; // token in the body, never in the address (logs)
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(30000) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) {
    const e = data.error || {};
    throw Object.assign(new Error(`Meta: ${e.error_user_msg || e.message || `HTTP ${res.status}`}`), {
      status: 502,
      badEvent: res.status === 400 && e.code !== 190, // something in the data: worth finding which event
    });
  }
  return data;
}

// Delivered in the last 7 days and not sent yet -> { ready: [{ orderId, event }], skipped: { reason: count } }
async function collect(now = new Date()) {
  const ships = await ShipwayShipment.find({ found: true, group: 'delivered', statusAt: { $gte: new Date(now.getTime() - MAX_AGE_MS) } })
    .select('orderId statusAt').sort({ statusAt: 1 }).lean();
  const skipped = {};
  if (!ships.length) return { ready: [], skipped };
  const ids = ships.map((s) => s.orderId);
  const [shops, sent] = await Promise.all([
    ShopifyOrder.find({ orderId: { $in: [...new Set([...ids, ...ids.map(OK.baseOf)])] } }).lean(),
    MetaCapiLog.find({ orderId: { $in: ids.map(OK.baseOf) } }).select('orderId').lean(),
  ]);
  const by = new Map(shops.map((s) => [s.orderId, s]));
  const done = new Set(sent.map((s) => s.orderId));
  const ready = [];
  for (const shipment of ships) {
    const key = OK.baseOf(shipment.orderId);
    if (done.has(key)) continue;
    const shop = by.get(shipment.orderId);
    const base = OK.isReplacement(shipment.orderId) ? by.get(key) : null;
    const why = blocker(shop, shipment, now);
    if (why) { skipped[why] = (skipped[why] || 0) + 1; continue; }
    done.add(key);
    ready.push({ orderId: key, event: buildEvent({ shop, base, shipment }, { eventName: cfg.meta.eventName, now }) });
  }
  return { ready, skipped };
}

const remember = (rows) => MetaCapiLog.bulkWrite(rows.map(({ orderId, event }) => ({
  updateOne: {
    filter: { orderId },
    update: { $setOnInsert: { orderId, eventName: event.event_name, eventTime: new Date(event.event_time * 1000), value: event.custom_data.value, sentAt: new Date() } },
    upsert: true,
  },
})), { ordered: false });

async function run() {
  if (!isConfigured()) throw notConfigured();
  if (running) throw Object.assign(new Error('Orders are already being sent to Meta'), { status: 409 });
  running = true;
  let sent = 0; let failed = 0; let error = '';
  try {
    const { ready, skipped } = await collect();
    for (let i = 0; i < ready.length; i += BATCH) {
      const batch = ready.slice(i, i + BATCH);
      try {
        await post(batch.map((r) => r.event));
        await remember(batch); sent += batch.length;
      } catch (e) {
        if (!e.badEvent) throw e; // wrong token, Meta down, no network: everything is retried next run
        // Meta rejects a whole request for one bad event: send one at a time so the good ones still arrive.
        for (const r of batch) {
          try { await post([r.event]); await remember([r]); sent++; } catch (one) { if (!one.badEvent) throw one; failed++; error = one.message; }
        }
      }
    }
    const out = { sent, failed, skipped, ...(error ? { error } : {}) };
    await Setting.findOneAndUpdate({ key: LAST_KEY }, { key: LAST_KEY, value: { at: new Date(), ok: !failed, ...out } }, { upsert: true });
    return out;
  } catch (e) {
    await Setting.findOneAndUpdate({ key: LAST_KEY }, { key: LAST_KEY, value: { at: new Date(), ok: false, sent, failed, error: e.message } }, { upsert: true }).catch(() => {});
    throw e;
  } finally { running = false; }
}

// Sends up to 5 waiting orders to the "Test events" tab only. They are NOT marked as sent. Note: Meta still processes test events.
async function test(code) {
  if (!isConfigured()) throw notConfigured();
  const testCode = String(code || cfg.meta.testCode || '').trim();
  if (!testCode) throw Object.assign(new Error('Type the test code from Events Manager > Test events (it looks like TEST12345).'), { status: 400 });
  const { ready } = await collect();
  if (!ready.length) throw Object.assign(new Error('No delivered order from the last 7 days is waiting to be sent.'), { status: 409 });
  const events = ready.slice(-5).map((r) => r.event);
  const reply = await post(events, testCode);
  return { tried: events.length, received: reply.events_received };
}

async function status() {
  const [last, total, waiting] = await Promise.all([Setting.findOne({ key: LAST_KEY }).lean(), MetaCapiLog.countDocuments(), collect()]);
  const match = {};
  for (const r of waiting.ready) for (const k of Object.keys(r.event.user_data)) match[k] = (match[k] || 0) + 1;
  return {
    configured: isConfigured(), enabled: cfg.meta.enabled, eventName: cfg.meta.eventName, intervalMin: cfg.meta.syncIntervalMin,
    totalSent: total, waiting: waiting.ready.length, skipped: waiting.skipped, match, last: last ? last.value : null,
  };
}

function start() {
  if (!cfg.meta.enabled) return;
  if (!isConfigured()) { console.log('[meta] META_CAPI_ENABLED=1 but META_PIXEL_ID / META_CAPI_ACCESS_TOKEN are missing: skipped'); return; }
  const tick = () => run().catch((e) => { if (e.status !== 409) console.warn('[meta] send failed:', e.message); });
  setTimeout(tick, 60000);
  setInterval(tick, cfg.meta.syncIntervalMin * 60 * 1000);
  console.log(`[meta] sending delivered orders as "${cfg.meta.eventName}" every ${cfg.meta.syncIntervalMin} min`);
}

module.exports = { run, test, status, collect, start, isConfigured };
