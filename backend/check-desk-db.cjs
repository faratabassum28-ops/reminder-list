require('dotenv').config();
const mongoose = require('mongoose');
(async () => {
  await mongoose.connect(process.env.MONGO_URI);
  const { DeskOrder } = require('./orders/src/models');
  console.log('ORDERS_MONGO_URI set:', !!process.env.ORDERS_MONGO_URI, '| ORDERS_DB_NAME:', process.env.ORDERS_DB_NAME || '(default mysoul_orders)');
  console.log('Reading database:', DeskOrder.db.name);
  console.log('Desk orders total:', await DeskOrder.countDocuments());
  console.log('In Dispatch queue:', await DeskOrder.countDocuments({ stage: 'dispatch' }));
  const steps = await DeskOrder.aggregate([{ $match: { stage: 'dispatch' } }, { $group: { _id: '$dq.step', n: { $sum: 1 }, lastSlip: { $max: '$dq.slip.at' } } }]);
  console.log('By step:', JSON.stringify(steps));
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
