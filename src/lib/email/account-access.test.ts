import test, { mock } from "node:test";
import assert from "node:assert/strict";
import type { EmailAccountDocument } from "./accounts";
import type { EmailAdmin } from "./auth";

const now = new Date();
const docs: Record<string, EmailAccountDocument> = {
  owned: { _id: "owned", provider: "imap", emailAddress: "a@example.com", displayName: "A", status: "connected", ownerId: "u1", createdAt: now, updatedAt: now },
  other: { _id: "other", provider: "imap", emailAddress: "b@example.com", displayName: "B", status: "connected", ownerId: "u2", createdAt: now, updatedAt: now },
  ws1: { _id: "ws1", provider: "imap", emailAddress: "c@example.com", displayName: "C", status: "connected", ownerId: "u2", workspaceId: "w1", createdAt: now, updatedAt: now },
  legacy: { _id: "legacy", provider: "titan", emailAddress: "d@example.com", displayName: "D", status: "connected", createdAt: now, updatedAt: now },
};

let lastUpdate: { filter: Record<string, unknown>; update: Record<string, unknown> } | null = null;
mock.module(new URL("./accounts.ts", import.meta.url).href, { namedExports: { getAccountDocument: async (id: string) => docs[id] ?? null } });
mock.module(new URL("./mongo.ts", import.meta.url).href, {
  namedExports: {
    emailCollection: async () => ({ updateOne: async (filter: Record<string, unknown>, update: Record<string, unknown>) => { lastUpdate = { filter, update }; return { modifiedCount: 1 }; } }),
    ensureEmailIndexes: async () => {},
  },
});

const access = await import("./account-access");

const reader: EmailAdmin = { id: "u1", name: "R", email: "r@example.com", permissions: ["email:read"] };
const full: EmailAdmin = { id: "u9", name: "F", email: "f@example.com", permissions: ["email:*"] };

test("owner can read own account; read-only admin cannot see another admin's account", () => {
  assert.equal(access.isAccountAccessibleToAdmin(docs.owned!, reader, "email:read"), true);
  assert.equal(access.isAccountAccessibleToAdmin(docs.other!, reader, "email:read"), false);
});

test("permission argument is enforced (owner without email:send cannot send)", () => {
  assert.equal(access.isAccountAccessibleToAdmin(docs.owned!, reader, "email:send"), false);
  assert.equal(access.isAccountAccessibleToAdmin(docs.owned!, { ...reader, permissions: ["email:read", "email:send"] }, "email:send"), true);
  assert.equal(access.isAccountAccessibleToAdmin(docs.owned!, { ...reader, permissions: [] }, "email:read"), false);
});

test("workspace isolation is never bypassed by wildcard permissions", () => {
  assert.equal(access.isAccountAccessibleToAdmin(docs.ws1!, { ...full, workspaceId: "w1" }, "email:read"), true);
  assert.equal(access.isAccountAccessibleToAdmin(docs.ws1!, { ...full, workspaceId: "w2" }, "email:read"), false);
  assert.equal(access.isAccountAccessibleToAdmin(docs.ws1!, { ...full, permissions: ["*"] }, "email:read"), false);
  assert.equal(access.isAccountAccessibleToAdmin(docs.other!, { ...full, workspaceId: "w2" }, "email:read"), false);
});

test("legacy accounts are not silently assigned: only full authority or explicit allowlist", () => {
  assert.equal(access.isAccountAccessibleToAdmin(docs.legacy!, reader, "email:read"), false);
  assert.equal(access.isAccountAccessibleToAdmin(docs.legacy!, { ...reader, permissions: ["contacts:read"] }, "email:read"), false);
  assert.equal(access.isAccountAccessibleToAdmin(docs.legacy!, full, "email:read"), true);
  process.env.EMAIL_LEGACY_ACCOUNT_USER_IDS = "u1";
  try {
    assert.equal(access.isAccountAccessibleToAdmin(docs.legacy!, reader, "email:read"), true);
  } finally {
    delete process.env.EMAIL_LEGACY_ACCOUNT_USER_IDS;
  }
  assert.equal(docs.legacy!.ownerId, undefined);
});

test("authorizeAccountForAdmin returns 404 for foreign and missing accounts (no enumeration)", async () => {
  await assert.rejects(() => access.authorizeAccountForAdmin("other", reader, "email:read"), (e: { status?: number }) => e.status === 404);
  await assert.rejects(() => access.authorizeAccountForAdmin("missing", reader, "email:read"), (e: { status?: number }) => e.status === 404);
  const ok = await access.authorizeAccountForAdmin("owned", reader, "email:read");
  assert.equal(ok.account._id, "owned");
  assert.equal(access.isAuthorizedAccount(ok), true);
});

test("forged AuthorizedAccount objects (e.g. from JSON) are rejected", () => {
  const forged = JSON.parse(JSON.stringify({ account: docs.other, actor: { kind: "internal", job: "scheduled-sync" }, permission: "email:sync" })) as unknown;
  assert.equal(access.isAuthorizedAccount(forged), false);
  assert.throws(() => access.assertAuthorizedAccount(forged), (e: { status?: number }) => e.status === 403);
});

test("assertAuthorizedAccount re-checks escalated permissions", async () => {
  const readAccess = await access.authorizeAccountForAdmin("owned", reader, "email:read");
  assert.throws(() => access.assertAuthorizedAccount(readAccess, "email:sync"), (e: { status?: number }) => e.status === 403);
});

test("filterAccessibleAccounts only lists accounts the admin may read", () => {
  const listed = access.filterAccessibleAccounts(Object.values(docs), reader).map((d) => d._id);
  assert.deepEqual(listed, ["owned"]);
  const fullListed = access.filterAccessibleAccounts(Object.values(docs), full).map((d) => d._id).sort();
  assert.deepEqual(fullListed, ["legacy", "other", "owned"]);
});

test("trusted sync context requires the server-side bearer secret", async () => {
  delete process.env.EMAIL_SYNC_CRON_SECRET;
  delete process.env.CRON_SECRET;
  assert.throws(() => access.createTrustedSyncContext(new Request("https://x.test/api")), (e: { status?: number }) => e.status === 503);
  process.env.EMAIL_SYNC_CRON_SECRET = "s".repeat(40);
  try {
    assert.throws(() => access.createTrustedSyncContext(new Request("https://x.test/api", { headers: { authorization: "Bearer wrong" } })), (e: { status?: number }) => e.status === 401);
    const ctx = access.createTrustedSyncContext(new Request("https://x.test/api", { headers: { authorization: `Bearer ${"s".repeat(40)}` } }));
    const internal = await access.authorizeAccountForInternalJob("legacy", ctx);
    assert.equal(internal.actor.kind, "internal");
    assert.throws(() => access.assertAuthorizedAccount(internal, "email:send"), (e: { status?: number }) => e.status === 403);
    await assert.rejects(() => access.authorizeAccountForInternalJob("legacy", { job: "scheduled-sync" }), (e: { status?: number }) => e.status === 403);
  } finally {
    delete process.env.EMAIL_SYNC_CRON_SECRET;
  }
});

test("legacy claim requires full authority and only targets unowned accounts", async () => {
  await assert.rejects(() => access.claimLegacyAccount("legacy", { ...reader, permissions: ["email:credentials"] }), (e: { status?: number }) => e.status === 403);
  const claimed = await access.claimLegacyAccount("legacy", { ...full, workspaceId: "w1" });
  assert.equal(claimed, true);
  assert.deepEqual(lastUpdate?.filter, { _id: "legacy", ownerId: { $exists: false }, workspaceId: { $exists: false } });
});
