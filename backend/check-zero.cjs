require('dotenv').config();
const mongoose = require('mongoose');
(async () => {
  await mongoose.connect(process.env.MONGO_URI);
  const { DeskOrder, ShopifyOrder } = require('./orders/src/models');
  const desks = await DeskOrder.find({ stage: 'dispatch' }).select('orderId restoredAt confirmedVia').lean();
  const shops = await ShopifyOrder.find({ orderId: { $in: desks.map(d => d.orderId) } }).select('orderId total itemsSummary cancelledAt').lean();
  const by = new Map(shops.map(s => [s.orderId, s]));
  const bad = desks.filter(d => { const s = by.get(d.orderId); return !s || !s.total || !s.itemsSummary; });
  console.log('In Dispatch:', desks.length, '| zero/empty:', bad.length);
  for (const d of bad) { const s = by.get(d.orderId) || {}; console.log('#' + d.orderId, '| total=', s.total, '| items=', JSON.stringify(s.itemsSummary || ''), '| cancelledInShopify=', !!s.cancelledAt, '| restored=', !!d.restoredAt, '| via=', d.confirmedVia || ''); }
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
