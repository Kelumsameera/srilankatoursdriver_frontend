import test from "node:test";
import assert from "node:assert/strict";
import { decodeCursor, encodeCursor, loadUnifiedPage, mergeBatches } from "./unified";
import type { EmailMessage, EmailProvider } from "./types";

function msg(id: string, date: string, accountId = "x"): EmailMessage {
  return { id, accountId, provider: "imap", folder: "INBOX", subject: id, from: [], to: [], cc: [], date, snippet: "", html: "", text: "", read: false, starred: false, hasAttachments: false, attachments: [], labels: [], references: [] };
}

test("merge sorts chronologically across accounts and tags each item with a composite key", () => {
  const r = mergeBatches([
    { accountId: "a", items: [msg("1", "2026-01-03T00:00:00Z"), msg("2", "2026-01-01T00:00:00Z")], hasMore: false },
    { accountId: "b", items: [msg("1", "2026-01-02T00:00:00Z")], hasMore: false },
  ], {}, 10);
  assert.deepEqual(r.items.map((i) => i.key), ["a:1", "b:1", "a:2"]);
  assert.equal(r.hasMore, false);
});

test("identical message ids in different accounts do not collide; provider cannot relabel account", () => {
  const r = mergeBatches([
    { accountId: "a", items: [msg("42", "2026-01-01T00:00:00Z", "spoofed")], hasMore: false },
    { accountId: "b", items: [msg("42", "2026-01-01T00:00:00Z")], hasMore: false },
  ], {}, 10);
  assert.deepEqual(r.items.map((i) => [i.key, i.accountId]), [["a:42", "a"], ["b:42", "b"]]);
});

test("pagination with identical timestamps is deterministic with no duplicates or gaps", async () => {
  const same = "2026-01-01T00:00:00Z";
  const data: Record<string, EmailMessage[]> = {
    a: [msg("1", same), msg("2", same), msg("3", same)],
    b: [msg("1", same), msg("2", same)],
    c: [msg("9", "2026-02-01T00:00:00Z"), msg("8", same)],
  };
  const open = async (accountId: string) => ({
    listMessages: async ({ offset = 0, limit = 25 }: { offset?: number; limit?: number }) => {
      const all = data[accountId]!;
      const items = all.slice(offset, offset + limit);
      return { items, total: all.length, offset, limit, hasMore: offset + limit < all.length };
    },
    close: async () => {},
  }) as unknown as EmailProvider;
  const keys: string[] = [];
  let cursor = {};
  for (let i = 0; i < 10; i++) {
    const page = await loadUnifiedPage(["a", "b", "c"], open, { folder: "INBOX", limit: 2 }, cursor);
    keys.push(...page.items.map((m) => m.key));
    if (!page.nextCursor) break;
    cursor = decodeCursor(page.nextCursor, ["a", "b", "c"]);
  }
  assert.deepEqual(keys, ["c:9", "a:1", "a:2", "a:3", "b:1", "b:2", "c:8"]);
  assert.equal(new Set(keys).size, keys.length);
});

test("a failing mailbox is reported without hiding the others", async () => {
  const open = async (accountId: string) => {
    if (accountId === "bad") throw new Error("boom with secret details");
    return { listMessages: async () => ({ items: [msg("1", "2026-01-01T00:00:00Z")], total: 1, offset: 0, limit: 25, hasMore: false }), close: async () => {} } as unknown as EmailProvider;
  };
  const page = await loadUnifiedPage(["good", "bad"], open, { folder: "INBOX", limit: 10 }, {});
  assert.deepEqual(page.items.map((i) => i.key), ["good:1"]);
  assert.deepEqual(page.failures, [{ accountId: "bad", message: "Mailbox could not be loaded" }]);
});

test("cursor decoding rejects garbage and drops unauthorized account ids", () => {
  assert.deepEqual(decodeCursor(encodeCursor({ a: 3, evil: 9, b: -1 }), ["a", "b"]), { a: 3 });
  assert.throws(() => decodeCursor("%%%notbase64json", ["a"]), /Invalid cursor/);
});

test("k-way merge only consumes per-account prefixes even when provider tie order differs", () => {
  const same = "2026-01-01T00:00:00Z";
  // Provider returns z before a for identical timestamps; we must not take "a" ahead of "z".
  const r = mergeBatches([{ accountId: "acc", items: [msg("z", same), msg("a", same)], hasMore: false }], {}, 1);
  assert.deepEqual(r.items.map((i) => i.id), ["z"]);
  assert.deepEqual(r.cursor, { acc: 1 });
  assert.equal(r.hasMore, true);
});

function largeMailbox(accountId: string, size: number, seed: number): EmailMessage[] {
  // Newest first, like providers. Coarse timestamps force many cross-account ties.
  return Array.from({ length: size }, (_, i) => msg(`${accountId}-${i}`, new Date(Date.UTC(2026, 0, 1) - Math.floor((i * (seed + 1)) / 3) * 60_000).toISOString(), accountId));
}

function simulatedProviders(data: Record<string, EmailMessage[]>, calls: { accountId: string; offset: number; limit: number }[]) {
  return async (accountId: string) =>
    ({
      listMessages: async ({ offset = 0, limit = 25 }: { offset?: number; limit?: number }) => {
        calls.push({ accountId, offset, limit });
        const all = data[accountId]!;
        return { items: all.slice(offset, offset + limit), total: all.length, offset, limit, hasMore: offset + limit < all.length };
      },
      close: async () => {},
    }) as unknown as EmailProvider;
}

test("large mailboxes: provider work per page is bounded by accounts × limit, independent of mailbox size", async () => {
  const ids = Array.from({ length: 12 }, (_, i) => `acct${i}`);
  const data = Object.fromEntries(ids.map((id, i) => [id, largeMailbox(id, 20_000, i)]));
  const calls: { accountId: string; offset: number; limit: number }[] = [];
  const open = simulatedProviders(data, calls);
  let cursor = {};
  const seen = new Set<string>();
  let previous = Infinity;
  const started = performance.now();
  for (let pageNo = 0; pageNo < 40; pageNo++) {
    calls.length = 0;
    const page = await loadUnifiedPage(ids, open, { folder: "INBOX", limit: 25 }, cursor);
    assert.ok(calls.length <= ids.length, "at most one provider request per account per page");
    assert.ok(calls.every((c) => c.limit <= 50), "per-request limit is capped");
    assert.equal(page.items.length, 25);
    for (const item of page.items) {
      assert.ok(!seen.has(item.key), `duplicate ${item.key}`);
      seen.add(item.key);
      const t = Date.parse(item.date);
      assert.ok(t <= previous, "chronological order holds across page boundaries");
      previous = t;
    }
    cursor = decodeCursor(page.nextCursor, ids);
  }
  const elapsed = performance.now() - started;
  assert.ok(elapsed < 2_000, `40 pages over 240k simulated messages took ${elapsed.toFixed(0)}ms`);
});

test("full walk across several mailboxes returns every message exactly once", async () => {
  const ids = ["a", "b", "c"];
  const data = { a: largeMailbox("a", 1_000, 0), b: largeMailbox("b", 731, 1), c: largeMailbox("c", 1_250, 2) };
  const open = simulatedProviders(data, []);
  let cursor = {};
  const seen = new Set<string>();
  for (let guard = 0; guard < 1_000; guard++) {
    const page = await loadUnifiedPage(ids, open, { folder: "INBOX", limit: 50 }, cursor);
    for (const item of page.items) {
      assert.ok(!seen.has(item.key));
      seen.add(item.key);
    }
    if (!page.hasMore) break;
    cursor = decodeCursor(page.nextCursor, ids);
  }
  assert.equal(seen.size, 1_000 + 731 + 1_250);
});
