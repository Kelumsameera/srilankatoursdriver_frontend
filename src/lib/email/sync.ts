import "server-only";
import { randomUUID } from "node:crypto";
import { emailCollection, ensureEmailIndexes } from "./mongo";
import { createProviderForAccount } from "./provider-factory";
import { setAccountUnread, type EmailAccountDocument } from "./accounts";
import { assertAuthorizedAccount, type AuthorizedAccount } from "./account-access";
import { EmailModuleError } from "./auth";

interface SyncStateDoc {
  accountId: string;
  folder: string;
  uidValidity?: string;
  lastUid?: string;
  historyId?: string;
  total?: number;
  unread?: number;
  uidValidityChangedAt?: Date;
  lastSyncAt?: Date;
  updatedAt: Date;
}

interface SyncLockDoc {
  _id: string;
  owner: string;
  expiresAt: Date;
}

export const SYNC_LOCK_TTL_MS = 120_000;
const MAX_BACKOFF_MS = 60 * 60_000;

export interface SyncResult {
  ok: boolean;
  message: string;
  unread: number;
  skipped?: "locked" | "backoff";
  uidValidityReset?: string[];
}

/** Durable (MongoDB) per-account lock. Expired locks are taken over; release only by the owner. */
export async function acquireSyncLock(accountId: string, owner: string, now = new Date()): Promise<boolean> {
  const locks = await emailCollection<SyncLockDoc>("email_sync_locks");
  try {
    const result = await locks.updateOne(
      { _id: accountId, $or: [{ expiresAt: { $lte: now } }, { owner }] },
      { $set: { owner, expiresAt: new Date(now.getTime() + SYNC_LOCK_TTL_MS) } },
      { upsert: true },
    );
    return result.matchedCount === 1 || result.upsertedCount === 1;
  } catch (error) {
    // Duplicate key on upsert = another live owner holds the lock.
    if (typeof error === "object" && error !== null && (error as { code?: number }).code === 11000) return false;
    throw error;
  }
}

export async function releaseSyncLock(accountId: string, owner: string): Promise<void> {
  const locks = await emailCollection<SyncLockDoc>("email_sync_locks");
  await locks.deleteOne({ _id: accountId, owner });
}

export function backoffDelayMs(consecutiveFailures: number): number {
  return Math.min(MAX_BACKOFF_MS, 60_000 * 2 ** Math.max(0, consecutiveFailures - 1));
}

async function recordFailure(account: EmailAccountDocument, message: string, reauth: boolean): Promise<void> {
  const accounts = await emailCollection<EmailAccountDocument>("email_accounts");
  const failures = (account.syncFailures ?? 0) + 1;
  const now = new Date();
  await accounts.updateOne(
    { _id: account._id },
    {
      $set: {
        status: "error",
        lastError: message.slice(0, 240),
        lastSyncAt: now,
        syncFailures: failures,
        nextSyncAttemptAt: new Date(now.getTime() + backoffDelayMs(failures)),
        ...(reauth ? { needsReauthentication: true } : {}),
        updatedAt: now,
      },
    },
  );
}

async function recordSuccess(accountId: string): Promise<void> {
  const accounts = await emailCollection<EmailAccountDocument>("email_accounts");
  const now = new Date();
  await accounts.updateOne(
    { _id: accountId },
    { $set: { status: "connected", lastSyncAt: now, lastSuccessfulSyncAt: now, syncFailures: 0, needsReauthentication: false, updatedAt: now }, $unset: { lastError: "", nextSyncAttemptAt: "" } },
  );
}

/**
 * Bounded, lock-protected synchronization of folder state + unread counters.
 * - Never runs concurrently for one account (durable lock with expiry/recovery).
 * - Detects UIDVALIDITY changes and resets the per-folder UID cursor (cached UIDs are invalid).
 * - Only marks success when every step completed; failures schedule exponential backoff.
 * - No serverless IMAP IDLE; short-lived provider connections only.
 */
export async function syncAccount(access: AuthorizedAccount, options: { respectBackoff?: boolean } = {}): Promise<SyncResult> {
  assertAuthorizedAccount(access, "email:sync");
  const account = access.account;
  const accountId = account._id;
  const next = account.nextSyncAttemptAt;
  if (options.respectBackoff && next && next.getTime() > Date.now()) return { ok: false, message: "Synchronization is backing off after recent failures", unread: account.unreadCount ?? 0, skipped: "backoff" };
  await ensureEmailIndexes();
  const owner = randomUUID();
  if (!(await acquireSyncLock(accountId, owner))) return { ok: false, message: "Synchronization already in progress", unread: account.unreadCount ?? 0, skipped: "locked" };
  let provider: Awaited<ReturnType<typeof createProviderForAccount>> | undefined;
  try {
    provider = await createProviderForAccount(access);
    const test = await provider.testConnection();
    if (!test.ok) {
      await recordFailure(account, test.message, /reconnect/i.test(test.message));
      return { ok: false, message: test.message, unread: 0 };
    }
    const folders = await provider.listFolders();
    const unread = folders.filter((f) => f.kind === "inbox" || f.kind === "custom").reduce((sum, folder) => sum + (folder.unread ?? 0), 0);
    const states = await emailCollection<SyncStateDoc>("email_sync_state");
    const now = new Date();
    const uidValidityReset: string[] = [];
    for (const folder of folders) {
      const previous = await states.findOne({ accountId, folder: folder.path });
      const changed = Boolean(previous?.uidValidity && folder.uidValidity && previous.uidValidity !== folder.uidValidity);
      if (changed) uidValidityReset.push(folder.path);
      await states.updateOne(
        { accountId, folder: folder.path },
        {
          $set: {
            accountId,
            folder: folder.path,
            ...(folder.uidValidity ? { uidValidity: folder.uidValidity } : {}),
            total: folder.total,
            unread: folder.unread,
            lastSyncAt: now,
            updatedAt: now,
            ...(changed ? { uidValidityChangedAt: now } : {}),
          },
          ...(changed ? { $unset: { lastUid: "" } } : {}),
        },
        { upsert: true },
      );
    }
    await setAccountUnread(accountId, unread);
    await recordSuccess(accountId);
    return { ok: true, message: "Synchronization completed", unread, ...(uidValidityReset.length ? { uidValidityReset } : {}) };
  } catch (error) {
    const reauth = error instanceof EmailModuleError && error.code === "REAUTH_REQUIRED";
    const message = error instanceof EmailModuleError ? error.message : "Synchronization failed";
    await recordFailure(account, message, reauth);
    return { ok: false, message, unread: 0 };
  } finally {
    await provider?.close().catch(() => undefined);
    await releaseSyncLock(accountId, owner);
  }
}
