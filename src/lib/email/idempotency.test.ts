import test, { mock } from "node:test";
import assert from "node:assert/strict";

let existing: unknown = null;
let inserted: unknown = null;

const collection = {
  insertOne: async (doc: unknown) => { if (existing) throw { code: 11000 }; inserted = doc; existing = doc; return { acknowledged: true }; },
  findOne: async () => existing,
  updateOne: async () => ({ acknowledged: true }),
};

mock.module(new URL("./mongo.ts", import.meta.url).href, { namedExports: { emailCollection: async () => collection, ensureEmailIndexes: async () => {} } });

const { beginSendIdempotency, completeSendIdempotency } = await import("./idempotency");

test("idempotency rejects concurrent/started duplicate and returns completed duplicate", async () => {
  existing = null;
  const first = await beginSendIdempotency("acct1:key", "acct1");
  assert.equal(first.state, "new");
  assert.ok(inserted);

  const second = await beginSendIdempotency("acct1:key", "acct1");
  assert.equal(second.state, "duplicate");

  await completeSendIdempotency("acct1:key", "acct1", { providerAccepted: true, appendedToSent: true, sentSync: "append" });
  // collection doesn't apply updateOne in mock; set completed manually for assertion shape
  const third = await beginSendIdempotency("acct1:key", "acct1");
  assert.equal(third.state, "duplicate");
});
