import test, { mock } from "node:test";
import assert from "node:assert/strict";

const now = new Date();
const docs: Record<string, unknown> = {
  mine: { _id: "mine", provider: "imap", emailAddress: "a@example.com", displayName: "A", status: "connected", ownerId: "u1", createdAt: now, updatedAt: now },
  theirs: { _id: "theirs", provider: "imap", emailAddress: "b@example.com", displayName: "B", status: "connected", ownerId: "u2", createdAt: now, updatedAt: now },
};
mock.module(new URL("./accounts.ts", import.meta.url).href, { namedExports: { getAccountDocument: async (id: string) => docs[id] ?? null } });
mock.module(new URL("./mongo.ts", import.meta.url).href, { namedExports: { emailCollection: async () => ({}), ensureEmailIndexes: async () => {} } });
mock.module(new URL("./rate-limit.ts", import.meta.url).href, { namedExports: { checkEmailRateLimit: async () => ({ allowed: true, retryAfterMs: 0 }) } });

let sessionUser: Record<string, unknown> = { id: "u1", email: "u1@example.com", name: "U1", permissions: ["email:read", "email:sync"], status: "active" };
globalThis.fetch = (async () => new Response(JSON.stringify({ success: true, data: { user: sessionUser } }), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch;

const { emailAccountRoute } = await import("./route-helpers");

function req(method: string, headers: Record<string, string> = {}) {
  return new Request("https://admin.test/api/admin/email/accounts/x", { method, headers: { cookie: "session=1", host: "admin.test", ...headers } });
}

test("route denies another admin's account with 404 and never runs the handler", async () => {
  let ran = false;
  const res = await emailAccountRoute(req("GET"), "email:read", "theirs", async () => { ran = true; return 1; }, { mutate: false });
  assert.equal(res.status, 404);
  assert.equal(ran, false);
});

test("route passes an authorized account to the handler for the owner", async () => {
  const res = await emailAccountRoute(req("GET"), "email:read", "mine", async (access) => access.account._id, { mutate: false });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { success: true, data: "mine" });
});

test("route enforces CSRF before authorization on mutations", async () => {
  let ran = false;
  const res = await emailAccountRoute(req("POST"), "email:sync", "mine", async () => { ran = true; return 1; });
  assert.equal(res.status, 403);
  assert.equal(ran, false);
});

test("route enforces RBAC: read-only admin cannot sync even their own account", async () => {
  sessionUser = { ...sessionUser, permissions: ["email:read"] };
  let ran = false;
  const res = await emailAccountRoute(req("POST", { "x-requested-with": "fetch", origin: "https://admin.test" }), "email:sync", "mine", async () => { ran = true; return 1; });
  assert.equal(res.status, 403);
  assert.equal(ran, false);
});

test("unauthenticated requests are rejected", async () => {
  const res = await emailAccountRoute(new Request("https://admin.test/x"), "email:read", "mine", async () => 1, { mutate: false });
  assert.equal(res.status, 401);
});
