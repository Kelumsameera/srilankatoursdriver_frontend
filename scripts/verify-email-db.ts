import { getEmailDb, getMongoClient, ensureEmailIndexes } from "../src/lib/email/mongo";
import { validateEmailEnvironment } from "../src/lib/email/env";

const env = validateEmailEnvironment({ requireMongo: true, requireEncryption: true, requireGoogle: false });
if (!env.ok) {
  console.error(JSON.stringify({ ok: false, errors: env.errors, warnings: env.warnings }, null, 2));
  process.exit(1);
}

const client = await getMongoClient();
try {
  await client.db("admin").command({ ping: 1 });
  await ensureEmailIndexes();
  const db = await getEmailDb();
  const collections = await db.listCollections().toArray();
  const emailCollections = collections.map((c) => c.name).filter((name) => name.startsWith("email_")).sort();
  const indexReport: Record<string, string[]> = {};
  for (const name of emailCollections) {
    const indexes = await db.collection(name).indexes();
    indexReport[name] = indexes.map((index) => index.name ?? "unnamed").sort();
  }
  console.log(JSON.stringify({ ok: true, ping: true, indexesCreated: true, collections: emailCollections, indexes: indexReport, warnings: env.warnings }, null, 2));
} catch {
  console.error(JSON.stringify({ ok: false, error: "MongoDB ping/index verification failed" }, null, 2));
  process.exit(1);
} finally {
  await client.close();
}
