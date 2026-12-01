import test, { mock } from "node:test";
import assert from "node:assert/strict";

let lastFindOneFilter: Record<string, unknown> | null = null;
let lastDeleteManyFilters: Record<string, unknown>[] = [];

const collection = {
  findOne: async (filter: Record<string, unknown>) => { lastFindOneFilter = filter; return null; },
  find: () => ({ sort: () => ({ toArray: async () => [] }) }),
  updateOne: async () => ({ acknowledged: true }),
  insertOne: async () => ({ acknowledged: true }),
  deleteOne: async () => ({ deletedCount: 1 }),
  createIndex: async () => "ok",
};

mock.module(new URL("./mongo.ts", import.meta.url).href, { namedExports: { emailCollection: async () => collection, ensureEmailIndexes: async () => {}, getEmailDb: async () => ({ collection: () => ({ deleteMany: async (filter: Record<string, unknown>) => { lastDeleteManyFilters.push(filter); return { deletedCount: 0 }; } }) }) } });

const accounts = await import("./accounts");

test("account isolation filters by account id", async () => {
  await accounts.getAccountDocument("acct1");
  assert.deepEqual(lastFindOneFilter, { _id: "acct1" });
  await accounts.getAccountDocument("acct2");
  assert.deepEqual(lastFindOneFilter, { _id: "acct2" });
});

test("requireAccount rejects unknown account", async () => {
  await assert.rejects(() => accounts.requireAccount("missing"), /not found/);
});

test("deleting an account scopes cleanup and does not touch provider mailbox", async () => {
  lastDeleteManyFilters = [];
  await accounts.deleteAccount("acct1");
  assert.ok(lastDeleteManyFilters.every((filter) => filter.accountId === "acct1"));
  assert.ok(lastDeleteManyFilters.some((filter) => filter.accountId === "acct1"));
});

test("public account metadata never includes encrypted or decrypted credentials", async () => {
  const pub = await accounts.toPublicAccount({
    _id: "a1", provider: "imap", emailAddress: "a@example.com", displayName: "A", status: "connected",
    credentialsEncrypted: "ENC-SECRET", oauthTokensEncrypted: "ENC-OAUTH",
    smtpServer: { host: "smtp.example.com", port: 465, tlsMode: "tls", credentialsEncrypted: "ENC-SMTP" },
    createdAt: new Date(), updatedAt: new Date(),
  });
  const json = JSON.stringify(pub);
  for (const secret of ["ENC-SECRET", "ENC-OAUTH", "ENC-SMTP", "credentialsEncrypted", "password", "refreshToken"]) assert.ok(!json.includes(secret), secret);
});
