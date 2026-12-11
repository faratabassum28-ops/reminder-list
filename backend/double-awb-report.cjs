// Which orders got MORE THAN ONE AWB?  Run on the server or on a PC that has the same .env as the backend (MONGO_URI, ORDERS_MONGO_URI,
// SHIPROCKET_EMAIL / SHIPROCKET_PASSWORD):
//     cd backend && node double-awb-report.js              (newest 600 Shiprocket orders)
//     node double-awb-report.js --pages 15                  (newest 1500)
//     node double-awb-report.js --days 3                    (only orders saved/changed in the last 3 days, local checks)
// Writes double-awb-report.csv (open it in Excel / Google Sheets) and prints a summary. It only READS: nothing is changed in Shiprocket or the database.
require('dotenv').config();
const fs = require('fs');
const mongoose = require('mongoose');
const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i > -1 ? Number(process.argv[i + 1]) || d : d; };
(async () => {
  const pages = arg('pages', 6), days = arg('days', 0);
  await mongoose.connect(process.env.MONGO_URI);
  const M = require('./orders/src/models'); const D = require('./orders/src/lib/doubleAwb'); const SR = require('./orders/src/services/shiprocketClient');
  const since = days ? new Date(Date.now() - days * 864e5) : null; const when = since ? { updatedAt: { $gte: since } } : {};
  let rows = [];
  if (SR.isConfigured()) {
    try { const list = await SR.recentOrders(pages * 100, { fresh: true, pages }); console.log(`Shiprocket: ${list.length} orders read`); rows.push(...D.fromShiprocket(list)); }
    catch (e) { console.log('Shiprocket could not be read:', e.message); }
  } else console.log('Shiprocket is not set up in this .env (SHIPROCKET_EMAIL / SHIPROCKET_PASSWORD) - only the saved data is checked.');
  const [desk, shipments, shopify] = await Promise.all([
    M.DeskOrder.find({ ...when, $or: [{ 'dq.awb.awb': { $type: 'string' } }, { 'dq.packed.awb': { $type: 'string' } }] }).select('orderId dq.awb dq.packed').lean(),
    M.ShipwayShipment.find({ found: true, awb: { $type: 'string' } }).select('orderId awb provider carrier status').lean(),
    M.ShopifyOrder.find({ ...when, 'tracking.1': { $exists: true } }).select('orderId tracking').lean(),
  ]);
  rows.push(...D.fromLocal({ desk, shipments, shopify }));
  const s = D.summarise(rows);
  fs.writeFileSync('double-awb-report.csv', '﻿' + D.toCsv(rows));
  console.log(`\n${s.orders} orders with more than one AWB (${rows.length} AWB lines) -> double-awb-report.csv`);
  console.log('By kind:', s.byKind);
  const hrs = Object.keys(s.byHour).map(Number).sort((a, b) => a - b);
  if (hrs.length) { console.log('\nWhen the extra AWBs were made (India time, by hour):'); for (const h of hrs) console.log(`  ${String(h).padStart(2, '0')}:00  ${'#'.repeat(Math.min(60, s.byHour[h]))} ${s.byHour[h]}`); }
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
