import test, { mock } from "node:test";
import assert from "node:assert/strict";

process.env.GOOGLE_CLIENT_ID = "test-client";
process.env.GOOGLE_CLIENT_SECRET = "test-secret";
process.env.GOOGLE_REDIRECT_URI = "https://www.srilankabesttourdriverandguide.com/api/admin/email/oauth/google/callback";
process.env.EMAIL_ENCRYPTION_KEY = "test-encryption-key-test-encryption-key";

let stateRecord: unknown = null;
let deleteCalled = false;
let setRefreshCalled = false;
let exchangeCalled = false;
let profileEmail = "srilankatoursdriver@gmail.com";
const upserts: { emailAddress: string; expectedAccountId?: string }[] = [];

const states = {
  findOne: async () => stateRecord,
  findOneAndDelete: async () => {
    const record = stateRecord;
    if (record) deleteCalled = true;
    stateRecord = null;
    return record;
  },
  deleteOne: async () => { deleteCalled = true; return { acknowledged: true }; },
  insertOne: async () => ({ acknowledged: true }),
};

class FakeOAuth2Client {
  constructor() {}
  generateAuthUrl() { return "https://accounts.google.com/o/oauth2/v2/auth"; }
  async getToken() { exchangeCalled = true; return { tokens: { refresh_token: "refresh", access_token: "access" } }; }
  setCredentials() {}
  async request() { return { data: { email: profileEmail, verified_email: true } }; }
  async revokeToken() {}
}

mock.module("google-auth-library", {
  namedExports: { OAuth2Client: FakeOAuth2Client, CodeChallengeMethod: { S256: "S256", Plain: "plain" } },
});

const mongoUrl = new URL("./mongo.ts", import.meta.url).href;
mock.module(mongoUrl, {
  namedExports: {
    emailCollection: async () => states,
    ensureEmailIndexes: async () => {},
    getEmailDb: async () => ({ collection: () => states }),
  },
});

const accountsUrl = new URL("./accounts.ts", import.meta.url).href;
mock.module(accountsUrl, {
  namedExports: {
    upsertOAuthAccount: async (input: { emailAddress: string; credentialsEncrypted: string; expectedAccountId?: string }) => {
      assert.ok(!input.credentialsEncrypted.includes("refresh"), "tokens must be encrypted before storage");
      upserts.push(input);
      setRefreshCalled = true;
      return input.expectedAccountId ?? "new-account";
    },
    getAccountDocument: async (id: string) => (id === "gmail" ? { _id: "gmail", provider: "gmail", emailAddress: "srilankatoursdriver@gmail.com" } : null),
  },
});

const auditUrl = new URL("./audit.ts", import.meta.url).href;
mock.module(auditUrl, { namedExports: { recordEmailAudit: async () => {} } });

const { completeGoogleOAuth } = await import("./oauth");
const admin = { id: "u1", name: "Admin", email: "admin@example.com", permissions: ["*"] };

test("OAuth state validation rejects missing, expired and wrong-user states", async () => {
  stateRecord = null;
  await assert.rejects(() => completeGoogleOAuth(admin, { state: "bad", code: "code" }), /Invalid or expired OAuth state/);
  assert.equal(exchangeCalled, false);

  stateRecord = { _id: "s", state: "state", accountId: "gmail", adminUserId: "other", codeVerifier: "v", expiresAt: new Date(Date.now() + 60_000), createdAt: new Date() };
  await assert.rejects(() => completeGoogleOAuth(admin, { state: "state", code: "code" }), /Invalid or expired OAuth state/);
  assert.equal(exchangeCalled, false);

  stateRecord = { _id: "s", state: "state", accountId: "gmail", adminUserId: "u1", codeVerifier: "v", expiresAt: new Date(Date.now() - 1), createdAt: new Date() };
  await assert.rejects(() => completeGoogleOAuth(admin, { state: "state", code: "code" }), /Invalid or expired OAuth state/);
  assert.equal(exchangeCalled, false);
});

test("OAuth state is single-use and successful identity stores encrypted refresh token via server-only account service", async () => {
  stateRecord = { _id: "s", state: "state", accountId: "gmail", adminUserId: "u1", codeVerifier: "v", expiresAt: new Date(Date.now() + 60_000), createdAt: new Date() };
  deleteCalled = false;
  await completeGoogleOAuth(admin, { state: "state", code: "code" });
  assert.equal(deleteCalled, true);
  assert.equal(setRefreshCalled, true);
  // Replaying the same callback (or a concurrent duplicate) cannot reuse the consumed state.
  await assert.rejects(() => completeGoogleOAuth(admin, { state: "state", code: "code" }), /Invalid or expired OAuth state/);
});

test("OAuth identity mismatch rejects unexpected Gmail account", async () => {
  profileEmail = "someone-else@gmail.com";
  stateRecord = { _id: "s", state: "state", accountId: "gmail", adminUserId: "u1", codeVerifier: "v", expiresAt: new Date(Date.now() + 60_000), createdAt: new Date() };
  setRefreshCalled = false;
  await assert.rejects(() => completeGoogleOAuth(admin, { state: "state", code: "code" }), /Unexpected Gmail account/);
  assert.equal(setRefreshCalled, false);
  profileEmail = "srilankatoursdriver@gmail.com";
});

test("any verified Gmail / Workspace address can be connected as a new account (no fixed address)", async () => {
  profileEmail = "bookings@another-business.com";
  stateRecord = { _id: "s", state: "state", provider: "google", adminUserId: "u1", codeVerifier: "v", expiresAt: new Date(Date.now() + 60_000), createdAt: new Date() };
  upserts.length = 0;
  const result = await completeGoogleOAuth(admin, { state: "state", code: "code" });
  assert.equal(result.accountId, "new-account");
  assert.equal(upserts[0]?.emailAddress, "bookings@another-business.com");
  assert.equal(upserts[0]?.expectedAccountId, undefined);
  profileEmail = "srilankatoursdriver@gmail.com";
});

test("Google OAuth rejects a state issued for another workspace or for Microsoft", async () => {
  stateRecord = { _id: "s", state: "state", provider: "microsoft", adminUserId: "u1", codeVerifier: "v", expiresAt: new Date(Date.now() + 60_000), createdAt: new Date() };
  await assert.rejects(() => completeGoogleOAuth(admin, { state: "state", code: "code" }), /Invalid or expired OAuth state/);
  stateRecord = { _id: "s", state: "state", adminUserId: "u1", workspaceId: "w2", codeVerifier: "v", expiresAt: new Date(Date.now() + 60_000), createdAt: new Date() };
  await assert.rejects(() => completeGoogleOAuth(admin, { state: "state", code: "code" }), /Invalid or expired OAuth state/);
});
