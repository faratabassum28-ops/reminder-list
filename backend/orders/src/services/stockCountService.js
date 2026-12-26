// Reads the dispatched orders and keeps the opening count + stock movements (one Setting document). Rules: lib/stockCount.js.
const { DeskOrder, ShopifyOrder, ShipCase, Setting } = require('../models');
const S = require('../lib/stockCount');

const KEY = 'inventory.stockcount';
const read = async () => ((await Setting.findOne({ key: KEY }).lean()) || {}).value || null;
const write = (value) => Setting.findOneAndUpdate({ key: KEY }, { key: KEY, value }, { upsert: true });
// one change at a time, so two people saving together cannot overwrite each other
let chain = Promise.resolve();
const serial = (fn) => { const run = chain.then(fn, fn); chain = run.catch(() => {}); return run; };

async function itemsFor(ids) {
  if (!ids.length) return [];
  return ShopifyOrder.find({ orderId: { $in: ids }, test: { $ne: true } }).select('orderId items').lean();
}

async function report() {
  const count = await read();
  const items = S.ITEMS.map(({ key, name, suggested }) => ({ key, name, suggested }));
  if (!count) return { started: false, items, lowBelow: S.LOW_BELOW };
  const since = new Date(count.startedAt);
  const [sent, rto] = await Promise.all([
    DeskOrder.find({ 'dispatch.at': { $gte: since } }).select('orderId').lean(),
    ShipCase.find({ type: 'rto', 'received.result': 'fine', 'received.at': { $gte: since } }).select('orderId').lean(),
  ]);
  const [dispatched, returned] = await Promise.all([itemsFor(sent.map((d) => d.orderId)), itemsFor(rto.map((c) => c.orderId))]);
  return {
    started: true, items, startedAt: count.startedAt, startedBy: count.startedBy, dispatchedOrders: sent.length,
    // orders whose products are unknown here are reported, never silently skipped
    unknownOrders: sent.length - dispatched.length,
    moves: [...(count.moves || [])].reverse().slice(0, 50),
    ...S.summarise(count, dispatched, returned),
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
