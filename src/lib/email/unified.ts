import "server-only";
import { EmailModuleError } from "./auth";
import type { EmailMessage, EmailProvider } from "./types";

/**
 * Unified inbox: bounded fan-out + k-way merge across authorized accounts.
 *
 * - Each account is queried at its own offset (provider-side paging; no full mailbox download).
 * - Results are merged by (date desc, accountId asc, id asc) so identical timestamps across
 *   accounts still page deterministically with no duplicates or gaps.
 * - The cursor records how many items were consumed from each account.
 * - A failing mailbox is reported in `failures` and keeps its offset; other mailboxes still load.
 */

export const MAX_UNIFIED_ACCOUNTS = 12;
export const MAX_UNIFIED_LIMIT = 50;
const FAN_OUT_CONCURRENCY = 4;

export type UnifiedCursor = Record<string, number>;

export interface UnifiedItem extends EmailMessage {
  /** Stable composite identity: accountId + provider message id. */
  key: string;
}

export interface UnifiedPage {
  items: UnifiedItem[];
  nextCursor?: string;
  hasMore: boolean;
  failures: { accountId: string; message: string }[];
}

export function messageKey(accountId: string, messageId: string): string {
  return `${accountId}:${messageId}`;
}

export function encodeCursor(cursor: UnifiedCursor): string {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

/** Parses an untrusted cursor; ignores accounts not in the authorized list. */
export function decodeCursor(value: string | null | undefined, allowedAccountIds: readonly string[]): UnifiedCursor {
  if (!value) return {};
  if (value.length > 4096) throw new EmailModuleError(400, "Invalid cursor", "INVALID_CURSOR");
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
  } catch {
    throw new EmailModuleError(400, "Invalid cursor", "INVALID_CURSOR");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new EmailModuleError(400, "Invalid cursor", "INVALID_CURSOR");
  const out: UnifiedCursor = {};
  for (const id of allowedAccountIds) {
    const n = (parsed as Record<string, unknown>)[id];
    if (typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 100_000) out[id] = n;
  }
  return out;
}

function compare(a: UnifiedItem, b: UnifiedItem): number {
  const ta = Date.parse(a.date) || 0;
  const tb = Date.parse(b.date) || 0;
  if (ta !== tb) return tb - ta;
  if (a.accountId !== b.accountId) return a.accountId < b.accountId ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export interface AccountBatch {
  accountId: string;
  items: EmailMessage[];
  /** Provider reports more items beyond this batch. */
  hasMore: boolean;
}

/**
 * Pure k-way merge (unit-tested). Only ever consumes a PREFIX of each account's provider-ordered
 * batch, so the per-account offsets in the cursor stay exact even if a provider orders ties
 * differently from our comparator.
 */
export function mergeBatches(batches: AccountBatch[], cursor: UnifiedCursor, limit: number): { items: UnifiedItem[]; cursor: UnifiedCursor; hasMore: boolean } {
  const queues = batches.map((batch) => ({
    accountId: batch.accountId,
    hasMore: batch.hasMore,
    // Force the authoritative account id: a provider can never relabel another account's message.
    items: batch.items.map((message): UnifiedItem => ({ ...message, accountId: batch.accountId, key: messageKey(batch.accountId, message.id) })),
    pos: 0,
  }));
  const next: UnifiedCursor = { ...cursor };
  const page: UnifiedItem[] = [];
  const seen = new Set<string>();
  while (page.length < limit) {
    let best: (typeof queues)[number] | undefined;
    for (const queue of queues) {
      const head = queue.items[queue.pos];
      if (head && (!best || compare(head, best.items[best.pos]!) < 0)) best = queue;
    }
    if (!best) break;
    const item = best.items[best.pos++]!;
    next[best.accountId] = (next[best.accountId] ?? 0) + 1;
    if (seen.has(item.key)) continue; // provider returned a duplicate within its own batch
    seen.add(item.key);
    page.push(item);
  }
  const hasMore = queues.some((q) => q.pos < q.items.length || q.hasMore);
  return { items: page, cursor: next, hasMore };
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<PromiseSettledResult<R>[]> {
  const results: PromiseSettledResult<R>[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const index = next++;
        try {
          results[index] = { status: "fulfilled", value: await fn(items[index]!) };
        } catch (reason) {
          results[index] = { status: "rejected", reason };
        }
      }
    }),
  );
  return results;
}

export interface UnifiedQuery {
  folder: string;
  limit: number;
  search?: string;
  unreadOnly?: boolean;
  starredOnly?: boolean;
  hasAttachment?: boolean;
}

/**
 * Load one unified page. `openProvider` must return a provider for an ALREADY AUTHORIZED account
 * (see the route). Each provider is closed after use.
 */
export async function loadUnifiedPage(accountIds: string[], openProvider: (accountId: string) => Promise<EmailProvider>, query: UnifiedQuery, cursor: UnifiedCursor): Promise<UnifiedPage> {
  const limit = Math.min(MAX_UNIFIED_LIMIT, Math.max(1, Math.floor(query.limit)));
  const ids = accountIds.slice(0, MAX_UNIFIED_ACCOUNTS);
  const settled = await mapLimit(ids, FAN_OUT_CONCURRENCY, async (accountId) => {
    const provider = await openProvider(accountId);
    try {
      const result = await provider.listMessages({
        folder: query.folder,
        offset: cursor[accountId] ?? 0,
        limit,
        ...(query.search ? { search: query.search } : {}),
        ...(query.unreadOnly ? { unreadOnly: true } : {}),
        ...(query.starredOnly ? { starredOnly: true } : {}),
        ...(query.hasAttachment ? { hasAttachment: true } : {}),
      });
      return { accountId, items: result.items, hasMore: result.hasMore } satisfies AccountBatch;
    } finally {
      await provider.close().catch(() => undefined);
    }
  });
  const batches: AccountBatch[] = [];
  const failures: UnifiedPage["failures"] = [];
  settled.forEach((result, i) => {
    if (result.status === "fulfilled") batches.push(result.value);
    else failures.push({ accountId: ids[i]!, message: result.reason instanceof EmailModuleError && result.reason.code === "REAUTH_REQUIRED" ? "Needs to be reconnected" : "Mailbox could not be loaded" });
  });
  const merged = mergeBatches(batches, cursor, limit);
  return { items: merged.items, hasMore: merged.hasMore, failures, ...(merged.hasMore ? { nextCursor: encodeCursor(merged.cursor) } : {}) };
}
