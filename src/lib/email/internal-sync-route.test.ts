import test, { mock } from "node:test";
import assert from "node:assert/strict";

const now = new Date();
const accountDocs = Array.from({ length: 9 }, (_, i) => ({ _id: `acct${i}`, provider: "imap", emailAddress: `a${i}@example.com`, displayName: "", status: "connected", ownerId: "u1", createdAt: now, updatedAt: now }));
let findFilter: unknown = null;
let findLimit = 0;
const synced: string[] = [];

mock.module(new URL("./mongo.ts", import.meta.url).href, {
  namedExports: {
    ensureEmailIndexes: async () => {},
    emailCollection: async () => ({
      find: (filter: unknown) => {
        findFilter = filter;
        const chain = {
          sort: () => chain,
          limit: (n: number) => {
            findLimit = n;
            return chain;
          },
          toArray: async () => accountDocs.slice(0, findLimit).map(({ _id }) => ({ _id })),
        };
        return chain;
      },
    }),
  },
});
mock.module(new URL("./accounts.ts", import.meta.url).href, { namedExports: { getAccountDocument: async (id: string) => accountDocs.find((a) => a._id === id) ?? null } });
mock.module(new URL("./sync.ts", import.meta.url).href, {
  namedExports: {
    syncAccount: async (access: { account: { _id: string } }) => {
      synced.push(access.account._id);
      return { ok: true };
    },
  },
});

const { GET } = await import("../../app/api/admin/email/internal/sync/route");
const SECRET = "s".repeat(40);
const call = (authorization?: string) => GET(new Request("https://site.test/api/admin/email/internal/sync", { headers: authorization ? { authorization } : {} }));

test("fails closed with 503 when no sync secret is configured", async () => {
  delete process.env.EMAIL_SYNC_CRON_SECRET;
  delete process.env.CRON_SECRET;
  const res = await call(`Bearer ${SECRET}`);
  assert.equal(res.status, 503);
  assert.equal(synced.length, 0);
});

test("fails closed when the configured secret is too short", async () => {
  process.env.EMAIL_SYNC_CRON_SECRET = "short";
  const res = await call("Bearer short");
  assert.equal(res.status, 503);
  assert.equal(synced.length, 0);
});

test("rejects missing, wrong, differently sized and non-Bearer secrets", async () => {
  process.env.EMAIL_SYNC_CRON_SECRET = SECRET;
  for (const header of [undefined, "Bearer wrong", `Bearer ${"t".repeat(40)}`, `Bearer ${SECRET}x`, SECRET, `Basic ${SECRET}`]) {
    const res = await call(header);
    assert.equal(res.status, 401, String(header));
  }
  assert.equal(synced.length, 0);
});

test("authorized run syncs a bounded batch of due, non-reauth accounts", async () => {
  process.env.EMAIL_SYNC_CRON_SECRET = SECRET;
  const res = await call(`Bearer ${SECRET}`);
  assert.equal(res.status, 200);
  const body = (await res.json()) as { data: { synced: { accountId: string; ok: boolean }[] } };
  assert.equal(body.data.synced.length, 5, "at most 5 accounts per invocation");
  assert.deepEqual(synced, ["acct0", "acct1", "acct2", "acct3", "acct4"]);
  const filter = JSON.stringify(findFilter);
  assert.match(filter, /needsReauthentication/);
  assert.match(filter, /nextSyncAttemptAt/);
  assert.equal(res.headers.get("cache-control")?.includes("no-store"), true);
});
