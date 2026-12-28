// Reads the Shopify orders and keeps the opening count + stock movements (one Setting document). Rules: lib/stockCount.js.
const { ShopifyOrder, ShipwayShipment, Setting } = require('../models');
const { startOfDay } = require('../lib/istTime');
const shopify = require('./shopifySync');
const client = require('./shopifyClient');
const S = require('../lib/stockCount');

const KEY = 'inventory.stockcount';
const read = async () => ((await Setting.findOne({ key: KEY }).lean()) || {}).value || null;
const write = (value) => Setting.findOneAndUpdate({ key: KEY }, { key: KEY, value }, { upsert: true });
// one change at a time, so two people saving together cannot overwrite each other
let chain = Promise.resolve();
const serial = (fn) => { const run = chain.then(fn, fn); chain = run.catch(() => {}); return run; };

const DAY = 24 * 60 * 60 * 1000;
const FIELDS = 'orderId name createdAt updatedAt cancelledAt fulfillmentStatus shippedAt awbAt shipLive shipMoved tags items';

// Once per count: note what had already come back before it started, then re-read from Shopify every order changed since,
// so orders saved earlier get their fulfilment date.
let backfill = null;
async function prepare(count) {
  if (count.prepared === 2) return true; // 2: orders re-read with AWB dates and shipment status
  if (!count.oldReturns) {
    const before = await ShopifyOrder.find({ updatedAt: { $lt: new Date(count.startedAt) }, tags: /rto/i }).select('orderId tags').lean();
    const ids = before.filter((o) => (o.tags || []).some((t) => S.readTag(t) === 'rto_back')).map((o) => o.orderId);
    await serial(async () => { const c = await read(); if (!c.oldReturns) await write({ ...c, oldReturns: ids }); });
    count.oldReturns = ids;
  }
  if (!client.isConfigured() || backfill) return false;
  const since = new Date(new Date(count.startedAt).getTime() - DAY).toISOString();
  backfill = client.pullOrders({ query: `updated_at:>='${since}'`, onPage: shopify.upsertNodes })
    .then(() => serial(async () => write({ ...(await read()), prepared: 2 })))
    .catch((e) => console.warn('[stock] reading Shopify again failed:', e.message))
    .finally(() => { backfill = null; });
  return false;
}

// Shopify orders that matter to the count, with what courier tracking says about each.
async function load(count, now) {
  const orders = await ShopifyOrder.find({
    test: { $ne: true },
    $or: [{ createdAt: { $gte: new Date(now - 90 * DAY) } }, { updatedAt: { $gte: new Date(count.startedAt) } }],
  }).select(FIELDS).sort({ createdAt: 1 }).lean();
  // courier tracking shows whether a parcel with an AWB has moved, or the AWB was cancelled
  const ids = orders.filter((o) => o.cancelledAt || o.shipLive || /FULFILLED/.test(o.fulfillmentStatus || '')).map((o) => o.orderId);
  const found = ids.length ? await ShipwayShipment.find({ orderId: { $in: ids } }).select('orderId group').lean() : [];
  return { orders, courier: new Map(found.map((f) => [f.orderId, f.group])) };
}

async function report() {
  const count = await read();
  const items = S.ALL.map(({ key, name, free, suggested }) => ({ key, name, free, suggested }));
  if (!count) return { started: false, items: items.filter((i) => !i.free), lowBelow: S.LOW_BELOW };
  const ready = await prepare(count);
  const now = new Date();
  const { orders, courier } = await load(count, now);
  const tags = new Map();
  for (const o of orders) for (const t of o.tags || []) {
    if (/rto|transit|deliver|ship|pick|ndr|cancel/i.test(t) && !/prediction/i.test(t)) tags.set(t, (tags.get(t) || 0) + 1);
  }
  return {
    started: true, ready, items, startedAt: count.startedAt, startedBy: count.startedBy,
    moves: [...(count.moves || [])].reverse().slice(0, 50), alertsOn: !!process.env.STOCK_ALERT_SLACK_WEBHOOK_URL,
    tags: [...tags].map(([tag, orders]) => ({ tag, orders, read: S.readTag(tag) })).sort((a, b) => b.orders - a.orders).slice(0, 30),
    ...S.summarise(count, orders, { courier, now, todayFrom: startOfDay(now) }),
  };
}

const startCount = (user, body) => serial(async () => {
  if ((await read()) && !body.restart) throw Object.assign(new Error('The stock count is already running.'), { status: 409 });
  await write(S.newCount(body, user.name));
  return report();
});

// body: { type, note, lines: [{ key, qty }] } (one form, several items). Nothing is saved unless every line is valid.
const move = (user, body) => serial(async () => {
  const count = await read();
  if (!count) throw Object.assign(new Error('Start the stock count first.'), { status: 409 });
  const lines = Array.isArray(body.lines) && body.lines.length ? body.lines : [body];
  const moves = lines.map((l) => S.newMove({ type: body.type, note: body.note, key: l.key, qty: l.qty }, user.name));
  const uncounted = moves.find((m) => !count.opening[m.key]);
  if (uncounted) throw Object.assign(new Error('Enter the opening stock of the free item first.'), { status: 400 });
  count.moves = [...(count.moves || []), ...moves];
  await write(count);
  return report();
});

const opening = (body) => serial(async () => {
  const count = await read();
  if (!count) throw Object.assign(new Error('Start the stock count first.'), { status: 409 });
  count.opening = { ...count.opening, ...S.newOpening(body, count) };
  await write(count);
  return report();
});

// Once a day, from 10:00 India time: tell Slack which parcels have been red for over 48 hours.
async function alertStuck(now = new Date()) {
  const url = process.env.STOCK_ALERT_SLACK_WEBHOOK_URL;
  if (!url) return false;
  const ist = new Date(now.getTime() + 330 * 60 * 1000);
  const day = ist.toISOString().slice(0, 10);
  if (ist.getUTCHours() < 10) return false;
  const count = await read();
  if (!count || count.prepared !== 2 || count.alertedOn === day) return false;
  const { orders, courier } = await load(count, now);
  const stuck = S.summarise(count, orders, { courier, now }).notInTransit.filter((n) => n.stuck);
  if (stuck.length) {
    const name = process.env.STOCK_ALERT_NAME || 'Vanshita';
    const lines = stuck.slice(0, 40).map((n) => `• ${n.name} – ${n.items} – ${Math.floor(n.hours / 24)} days – ${n.why}`);
    if (stuck.length > 40) lines.push(`…and ${stuck.length - 40} more on the Inventory page`);
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: `🔴 ${name}: ${stuck.length} order(s) with an AWB are not in transit after 48 hours\n${lines.join('\n')}` }) });
    if (!res.ok) throw new Error(`Slack answered ${res.status}`);
  }
  await serial(async () => write({ ...(await read()), alertedOn: day }));
  return stuck.length > 0;
}

function start() {
  const tick = () => alertStuck().catch((e) => console.warn('[stock] daily alert failed:', e.message));
  setInterval(tick, 15 * 60 * 1000).unref();
}

module.exports = { report, startCount, move, opening, alertStuck, start };
