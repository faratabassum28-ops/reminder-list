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
const FIELDS = 'orderId name createdAt updatedAt cancelledAt fulfillmentStatus shippedAt shipLive tags items';

// Once per count: note what had already come back before it started, then re-read from Shopify every order changed since,
// so orders saved earlier get their fulfilment date.
let backfill = null;
async function prepare(count) {
  if (count.prepared) return true;
  if (!count.oldReturns) {
    const before = await ShopifyOrder.find({ updatedAt: { $lt: new Date(count.startedAt) }, tags: /rto/i }).select('orderId tags').lean();
    const ids = before.filter((o) => (o.tags || []).some((t) => S.readTag(t) === 'rto_back')).map((o) => o.orderId);
    await serial(async () => { const c = await read(); if (!c.oldReturns) await write({ ...c, oldReturns: ids }); });
    count.oldReturns = ids;
  }
  if (!client.isConfigured() || backfill) return false;
  const since = new Date(new Date(count.startedAt).getTime() - DAY).toISOString();
  backfill = client.pullOrders({ query: `updated_at:>='${since}'`, onPage: shopify.upsertNodes })
    .then(() => serial(async () => write({ ...(await read()), prepared: true })))
    .catch((e) => console.warn('[stock] reading Shopify again failed:', e.message))
    .finally(() => { backfill = null; });
  return false;
}

async function report() {
  const count = await read();
  const items = S.ITEMS.map(({ key, name, suggested }) => ({ key, name, suggested }));
  if (!count) return { started: false, items, lowBelow: S.LOW_BELOW };
  const ready = await prepare(count);
  const now = new Date();
  const orders = await ShopifyOrder.find({
    test: { $ne: true },
    $or: [{ createdAt: { $gte: new Date(now - 90 * DAY) } }, { updatedAt: { $gte: new Date(count.startedAt) } }],
  }).select(FIELDS).sort({ createdAt: 1 }).lean();
  // courier tracking is only used to check whether a cancelled order had already left
  const cancelled = orders.filter((o) => o.cancelledAt).map((o) => o.orderId);
  const moved = cancelled.length ? await ShipwayShipment.find({ orderId: { $in: cancelled }, group: { $in: ['transit', 'delivered', 'ndr', 'rto', 'lost'] } }).select('orderId').lean() : [];
  const tags = new Map();
  for (const o of orders) for (const t of o.tags || []) {
    if (/rto|transit|deliver|ship|pick|ndr|cancel/i.test(t) && !/prediction/i.test(t)) tags.set(t, (tags.get(t) || 0) + 1);
  }
  return {
    started: true, ready, items, startedAt: count.startedAt, startedBy: count.startedBy,
    moves: [...(count.moves || [])].reverse().slice(0, 50),
    tags: [...tags].map(([tag, orders]) => ({ tag, orders, read: S.readTag(tag) })).sort((a, b) => b.orders - a.orders).slice(0, 30),
    ...S.summarise(count, orders, { courierMoved: new Set(moved.map((m) => m.orderId)), now, todayFrom: startOfDay(now) }),
  };
}

const start = (user, body) => serial(async () => {
  if ((await read()) && !body.restart) throw Object.assign(new Error('The stock count is already running.'), { status: 409 });
  await write(S.newCount(body, user.name));
  return report();
});

const move = (user, body) => serial(async () => {
  const count = await read();
  if (!count) throw Object.assign(new Error('Start the stock count first.'), { status: 409 });
  count.moves = [...(count.moves || []), S.newMove(body, user.name)];
  await write(count);
  return report();
});

module.exports = { report, start, move };
