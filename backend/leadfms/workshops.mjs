import "dotenv/config";
import mongoose from "mongoose";
await mongoose.connect(process.env.MONGO_URI);
const { Lead } = await import("./models/Lead.js");
console.log("Total leads:", await Lead.countDocuments());
console.log(await Lead.aggregate([{ $group: { _id: "$workshop", n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: 30 }]));
process.exit(0);
