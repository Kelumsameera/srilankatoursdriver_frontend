import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

process.env.EMAIL_ENCRYPTION_KEY = "test-encryption-key-test-encryption-key";
process.env.MICROSOFT_CLIENT_ID = "11111111-2222-3333-4444-555555555555";
process.env.MICROSOFT_CLIENT_SECRET = "secret-value";
process.env.MICROSOFT_REDIRECT_URI = "https://admin.example.com/api/admin/email/oauth/microsoft/callback";
process.env.MICROSOFT_TENANT_ID = "common";

type Doc = Record<string, unknown> & { _id: string };
const stateDocs: Doc[] = [];
const accountDocs: Doc[] = [];
let reauthMarked = false;

function matches(doc: Doc, filter: Record<string, unknown>) {
  return Object.entries(filter).every(([k, v]) => doc[k] === v);
}
const statesCol = {
  insertOne: async (doc: Doc) => { stateDocs.push(doc); return { acknowledged: true }; },
  findOneAndDelete: async (filter: Record<string, unknown>) => {
    const i = stateDocs.findIndex((d) => matches(d, filter));
    return i < 0 ? null : stateDocs.splice(i, 1)[0];
  },
};
const accountsCol = {
  findOne: async (filter: Record<string, unknown>) => accountDocs.find((d) => matches(d, filter)) ?? null,
  updateOne: async (filter: Record<string, unknown>, update: { $set: Record<string, unknown> }) => {
    const doc = accountDocs.find((d) => matches(d, filter));
    if (!doc) return { modifiedCount: 0 };
    Object.assign(doc, update.$set);
    if (update.$set.needsReauthentication === true) reauthMarked = true;
    return { modifiedCount: 1 };
  },
};
mock.module(new URL("./mongo.ts", import.meta.url).href, {
  namedExports: { emailCollection: async (name: string) => (name === "email_oauth_states" ? statesCol : accountsCol), ensureEmailIndexes: async () => {} },
});
const upserts: Record<string, unknown>[] = [];
mock.module(new URL("./accounts.ts", import.meta.url).href, {
  namedExports: { upsertOAuthAccount: async (input: Record<string, unknown>) => { upserts.push(input); return "ms-account-1"; } },
});
mock.module(new URL("./audit.ts", import.meta.url).href, { namedExports: { recordEmailAudit: async () => {} } });

const ms = await import("./microsoft-oauth");
const { decryptSecret, encryptSecret } = await import("./crypto");

const admin = { id: "u1", name: "Admin", email: "admin@example.com", permissions: ["email:*"] };

interface Captured { url: string; body: string }
let calls: Captured[] = [];
let tokenReply: { status: number; json: Record<string, unknown> } = { status: 200, json: { access_token: "at-1", refresh_token: "rt-1", expires_in: 3600 } };
ms.setMicrosoftFetchForTesting((async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input);
  calls.push({ url, body: String(init?.body ?? "") });
  if (url.includes("/oauth2/v2.0/token")) return new Response(JSON.stringify(tokenReply.json), { status: tokenReply.status });
  if (url.startsWith("https://graph.microsoft.com/v1.0/me")) return new Response(JSON.stringify({ mail: "Owner@Outlook.com", displayName: "Owner" }), { status: 200 });
  return new Response("{}", { status: 404 });
}) as typeof fetch);

test("authorization URL uses PKCE S256, single state, Graph mail scopes and offline_access", async () => {
  const url = new URL(await ms.startMicrosoftOAuth(admin, { loginHint: "owner@outlook.com" }));
  assert.equal(url.origin + url.pathname, "https://login.microsoftonline.com/common/oauth2/v2.0/authorize");
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  const saved = stateDocs[stateDocs.length - 1]!;
  assert.equal(url.searchParams.get("state"), saved.state);
  assert.equal(url.searchParams.get("code_challenge"), createHash("sha256").update(String(saved.codeVerifier)).digest("base64url"));
  const scope = url.searchParams.get("scope") ?? "";
  for (const s of ["offline_access", "Mail.ReadWrite", "Mail.Send"]) assert.ok(scope.includes(s), s);
  assert.equal(url.searchParams.get("client_secret"), null);
});

test("callback rejects unknown, replayed, expired and other-admin states before any token exchange", async () => {
  calls = [];
  await assert.rejects(() => ms.completeMicrosoftOAuth(admin, { state: "nope", code: "c" }), /Invalid or expired/);
  stateDocs.push({ _id: "x1", state: "s-other", provider: "microsoft", adminUserId: "u2", codeVerifier: "v", expiresAt: new Date(Date.now() + 60_000), createdAt: new Date() });
  await assert.rejects(() => ms.completeMicrosoftOAuth(admin, { state: "s-other", code: "c" }), /Invalid or expired/);
  stateDocs.push({ _id: "x2", state: "s-old", provider: "microsoft", adminUserId: "u1", codeVerifier: "v", expiresAt: new Date(Date.now() - 1), createdAt: new Date() });
  await assert.rejects(() => ms.completeMicrosoftOAuth(admin, { state: "s-old", code: "c" }), /Invalid or expired/);
  assert.equal(calls.length, 0);
});

test("successful callback exchanges code with the PKCE verifier, verifies identity and stores encrypted tokens", async () => {
  calls = [];
  stateDocs.push({ _id: "x3", state: "s-good", provider: "microsoft", adminUserId: "u1", codeVerifier: "verifier-123", expiresAt: new Date(Date.now() + 60_000), createdAt: new Date() });
  const result = await ms.completeMicrosoftOAuth(admin, { state: "s-good", code: "auth-code" });
  assert.deepEqual(result, { accountId: "ms-account-1", emailAddress: "owner@outlook.com" });
  const tokenCall = new URLSearchParams(calls[0]!.body);
  assert.equal(tokenCall.get("code_verifier"), "verifier-123");
  assert.equal(tokenCall.get("grant_type"), "authorization_code");
  const stored = upserts[upserts.length - 1]!;
  assert.equal(stored.provider, "microsoft");
  assert.ok(!String(stored.credentialsEncrypted).includes("rt-1"));
  assert.equal(JSON.parse(decryptSecret(String(stored.credentialsEncrypted))).refreshToken, "rt-1");
  // single-use
  await assert.rejects(() => ms.completeMicrosoftOAuth(admin, { state: "s-good", code: "auth-code" }), /Invalid or expired/);
});

test("expired access token is refreshed and the rotated refresh token is persisted", async () => {
  const enc = encryptSecret(JSON.stringify({ accessToken: "old", refreshToken: "rt-old", expiresAt: Date.now() - 1000 }));
  const account = { _id: "acc-r", provider: "microsoft", emailAddress: "owner@outlook.com", displayName: "O", status: "connected", credentialsEncrypted: enc, createdAt: new Date(), updatedAt: new Date() };
  accountDocs.push({ ...account });
  tokenReply = { status: 200, json: { access_token: "at-new", refresh_token: "rt-rotated", expires_in: 3600 } };
  calls = [];
  const token = await ms.getMicrosoftAccessToken(account as never);
  assert.equal(token, "at-new");
  assert.equal(new URLSearchParams(calls[0]!.body).get("refresh_token"), "rt-old");
  const saved = JSON.parse(decryptSecret(String(accountDocs.find((d) => d._id === "acc-r")!.credentialsEncrypted)));
  assert.equal(saved.refreshToken, "rt-rotated");
});

test("valid access token is reused without a network call", async () => {
  const enc = encryptSecret(JSON.stringify({ accessToken: "fresh", refreshToken: "rt", expiresAt: Date.now() + 30 * 60_000 }));
  calls = [];
  assert.equal(await ms.getMicrosoftAccessToken({ _id: "a", credentialsEncrypted: enc } as never), "fresh");
  assert.equal(calls.length, 0);
});

test("invalid_grant marks the account for reauthentication and surfaces REAUTH_REQUIRED", async () => {
  const enc = encryptSecret(JSON.stringify({ accessToken: "old", refreshToken: "revoked", expiresAt: 0 }));
  accountDocs.push({ _id: "acc-x", credentialsEncrypted: enc });
  tokenReply = { status: 400, json: { error: "invalid_grant" } };
  reauthMarked = false;
  await assert.rejects(() => ms.getMicrosoftAccessToken({ _id: "acc-x", credentialsEncrypted: enc } as never), (e: { code?: string }) => e.code === "REAUTH_REQUIRED");
  assert.equal(reauthMarked, true);
});

test("Microsoft OAuth fails closed when not configured", async () => {
  const saved = process.env.MICROSOFT_CLIENT_SECRET;
  delete process.env.MICROSOFT_CLIENT_SECRET;
  try {
    await assert.rejects(() => ms.startMicrosoftOAuth(admin), (e: { code?: string }) => e.code === "OAUTH_NOT_CONFIGURED");
  } finally {
    process.env.MICROSOFT_CLIENT_SECRET = saved;
  }
});
