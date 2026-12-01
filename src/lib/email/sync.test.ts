import test, { mock } from "node:test";
import assert from "node:assert/strict";

type Doc = Record<string, unknown> & { _id?: string };
const locks = new Map<string, Doc>();
const syncStates: Doc[] = [];
const accountUpdates: Record<string, unknown>[] = [];

function lockMatches(doc: Doc, filter: { $or: Record<string, unknown>[] }) {
  return filter.$or.some((cond) => ("owner" in cond ? doc.owner === cond.owner : (doc.expiresAt as Date) <= ((cond.expiresAt as { $lte: Date }).$lte)));
}
const lockCol = {
  updateOne: async (filter: { _id: string; $or: Record<string, unknown>[] }, update: { $set: Doc }) => {
    const existing = locks.get(filter._id);
    if (existing) {
      if (!lockMatches(existing, filter)) {
        const err = new Error("E11000 duplicate key") as Error & { code: number };
        err.code = 11000;
        throw err;
      }
      Object.assign(existing, update.$set);
      return { matchedCount: 1, upsertedCount: 0 };
    }
    locks.set(filter._id, { _id: filter._id, ...update.$set });
    return { matchedCount: 0, upsertedCount: 1 };
  },
  deleteOne: async (filter: { _id: string; owner: string }) => {
    if (locks.get(filter._id)?.owner === filter.owner) locks.delete(filter._id);
    return { deletedCount: 1 };
  },
};
const stateCol = {
  findOne: async (f: Doc) => syncStates.find((s) => s.accountId === f.accountId && s.folder === f.folder) ?? null,
  updateOne: async (f: Doc, update: { $set: Doc; $unset?: Doc }) => {
    let doc = syncStates.find((s) => s.accountId === f.accountId && s.folder === f.folder);
    if (!doc) { doc = { ...f }; syncStates.push(doc); }
    Object.assign(doc, update.$set);
    for (const k of Object.keys(update.$unset ?? {})) delete doc[k];
    return { acknowledged: true };
  },
};
const accountCol = { updateOne: async (_f: Doc, update: { $set: Doc }) => { accountUpdates.push(update.$set); return { acknowledged: true }; } };

mock.module(new URL("./mongo.ts", import.meta.url).href, {
  namedExports: {
    emailCollection: async (name: string) => (name === "email_sync_locks" ? lockCol : name === "email_sync_state" ? stateCol : accountCol),
    ensureEmailIndexes: async () => {},
  },
});
let folders = [{ id: "INBOX", name: "Inbox", path: "INBOX", kind: "inbox", total: 10, unread: 3, uidValidity: "100" }];
let connectionOk = true;
let providerCreated = 0;
mock.module(new URL("./provider-factory.ts", import.meta.url).href, {
  namedExports: {
    createProviderForAccount: async () => {
      providerCreated++;
      return { testConnection: async () => ({ ok: connectionOk, message: connectionOk ? "ok" : "IMAP failed" }), listFolders: async () => folders, close: async () => {} };
    },
  },
});
mock.module(new URL("./accounts.ts", import.meta.url).href, { namedExports: { setAccountUnread: async () => {}, getAccountDocument: async () => null } });
const accessMod = { assertAuthorizedAccount: (v: unknown) => v };
mock.module(new URL("./account-access.ts", import.meta.url).href, { namedExports: accessMod });

const sync = await import("./sync");
const access = (extra: Record<string, unknown> = {}) => ({ account: { _id: "acc1", unreadCount: 0, ...extra }, actor: { kind: "internal", job: "scheduled-sync" }, permission: "email:sync" }) as never;

test("durable lock prevents concurrent sync and recovers after expiry", async () => {
  assert.equal(await sync.acquireSyncLock("L", "owner-a"), true);
  assert.equal(await sync.acquireSyncLock("L", "owner-b"), false);
  assert.equal(await sync.acquireSyncLock("L", "owner-b", new Date(Date.now() + sync.SYNC_LOCK_TTL_MS + 1)), true, "expired lock is recovered");
  await sync.releaseSyncLock("L", "owner-a"); // not the owner any more: no effect
  assert.equal(locks.get("L")?.owner, "owner-b");
});

test("a locked account is skipped without opening a provider connection", async () => {
  locks.set("acc1", { _id: "acc1", owner: "someone", expiresAt: new Date(Date.now() + 60_000) });
  providerCreated = 0;
  const result = await sync.syncAccount(access());
  assert.equal(result.skipped, "locked");
  assert.equal(providerCreated, 0);
  locks.delete("acc1");
});

test("successful sync records success, counts unread and releases the lock", async () => {
  accountUpdates.length = 0;
  const result = await sync.syncAccount(access());
  assert.equal(result.ok, true);
  assert.equal(result.unread, 3);
  assert.ok(accountUpdates.some((u) => u.status === "connected" && u.lastSuccessfulSyncAt instanceof Date));
  assert.equal(locks.has("acc1"), false);
});

test("UIDVALIDITY change resets the folder UID cursor", async () => {
  const inbox = syncStates.find((s) => s.folder === "INBOX")!;
  inbox.lastUid = "55";
  folders = [{ ...folders[0]!, uidValidity: "200" }];
  const result = await sync.syncAccount(access());
  assert.deepEqual(result.uidValidityReset, ["INBOX"]);
  assert.equal(inbox.lastUid, undefined);
  assert.equal(inbox.uidValidity, "200");
});

test("failed sync is never marked successful and schedules exponential backoff", async () => {
  connectionOk = false;
  accountUpdates.length = 0;
  const result = await sync.syncAccount(access({ syncFailures: 2 }));
  assert.equal(result.ok, false);
  const update = accountUpdates[0]!;
  assert.equal(update.status, "error");
  assert.equal(update.lastSuccessfulSyncAt, undefined);
  assert.equal(update.syncFailures, 3);
  const delay = (update.nextSyncAttemptAt as Date).getTime() - Date.now();
  assert.ok(delay > 3.5 * 60_000 && delay <= 4 * 60_000, String(delay));
  assert.equal(locks.has("acc1"), false);
  connectionOk = true;
});

test("scheduled sync respects backoff window", async () => {
  providerCreated = 0;
  const result = await sync.syncAccount(access({ nextSyncAttemptAt: new Date(Date.now() + 60_000) }), { respectBackoff: true });
  assert.equal(result.skipped, "backoff");
  assert.equal(providerCreated, 0);
  assert.equal(sync.backoffDelayMs(1), 60_000);
  assert.equal(sync.backoffDelayMs(20), 60 * 60_000);
});
