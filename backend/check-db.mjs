import "dotenv/config";
import mongoose from "mongoose";
await mongoose.connect(process.env.MONGO_URI);
console.log("Connected to database:", mongoose.connection.name);
const client = mongoose.connection.getClient();
const { databases } = await client.db().admin().listDatabases();
for (const d of databases) {
  if (["admin", "local", "config"].includes(d.name)) continue;
  const cols = (await client.db(d.name).listCollections().toArray()).map((c) => c.name);
  const doers = cols.includes("doers") ? await client.db(d.name).collection("doers").countDocuments() : 0;
  const tasks = cols.includes("workshoptasks") ? await client.db(d.name).collection("workshoptasks").countDocuments() : 0;
  console.log(`${d.name}: doers=${doers}, workshoptasks=${tasks}`);
}
process.exit(0);
