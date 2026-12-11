require('dotenv').config();
const mongoose = require('mongoose');
(async () => {
  await mongoose.connect(process.env.MONGO_URI);
  const svc = require('./orders/src/services/deskService');
  console.log(await svc.autoSlipSweep({ limit: 2000 }));
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
