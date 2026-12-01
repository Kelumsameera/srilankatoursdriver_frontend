import test, { mock } from "node:test";
import assert from "node:assert/strict";

const account = { _id: "acct1", provider: "titan" as const, emailAddress: "info@srilankatoursdriver.com", displayName: "Sri Lanka Tours Driver", status: "connected" as const, createdAt: new Date(), updatedAt: new Date() };

const requireAccountMock = async (id: string) => { assert.equal(id, "acct1"); return account; };
let providerSend: (_input: unknown) => Promise<{ providerAccepted: boolean; messageId?: string; appendedToSent: boolean; sentSync: "append" | "none" | "manual" | "provider" }> = async () => ({ providerAccepted: true, messageId: "<m@example.com>", appendedToSent: true, sentSync: "append" as const });
let providerClosed = false;
let beginResult: { state: "new" | "duplicate"; result?: unknown } = { state: "new" };
let failed = false;
let completed = false;
let auditCalled = false;

mock.module(new URL("./accounts.ts", import.meta.url).href, { namedExports: { requireAccount: (id: string) => requireAccountMock(id), getAccountDocument: async (id: string) => ({ ...(await requireAccountMock(id)), ownerId: "u1" }) } });
mock.module(new URL("./provider-factory.ts", import.meta.url).href, { namedExports: { createProviderForAccount: async () => ({ sendMail: (input: unknown) => providerSend(input), close: async () => { providerClosed = true; } }) } });
mock.module(new URL("./signatures.ts", import.meta.url).href, { namedExports: { getSignature: async () => null } });
mock.module(new URL("./idempotency.ts", import.meta.url).href, { namedExports: { beginSendIdempotency: async () => beginResult, completeSendIdempotency: async () => { completed = true; }, failSendIdempotency: async () => { failed = true; } } });
mock.module(new URL("./audit.ts", import.meta.url).href, { namedExports: { recordEmailAudit: async () => { auditCalled = true; } } });

const { sendEmail } = await import("./send");
const admin = { id: "u1", name: "Admin", email: "admin@example.com", permissions: ["email:send"] };

function command(overrides: Record<string, unknown> = {}) {
  return {
    accountId: "acct1",
    to: "guest@example.com",
    subject: "Test",
    text: "hello",
    confirmed: true,
    idempotencyKey: "key-1",
    ...overrides,
  };
}

test("email sending requires explicit confirmation and stable idempotency key", async () => {
  await assert.rejects(() => sendEmail(admin, command({ confirmed: false })), /explicit confirmation/);
  await assert.rejects(() => sendEmail(admin, command({ idempotencyKey: "" })), /Idempotency-Key/);
});

test("email sending rejects header injection before provider", async () => {
  providerClosed = false;
  await assert.rejects(() => sendEmail(admin, command({ to: "guest@example.com\r\nBcc:evil@example.com" })), /Invalid email address/);
});

test("safe email sending calls provider once, completes idempotency and audits without body", async () => {
  providerClosed = false; completed = false; auditCalled = false; failed = false;
  let calls = 0;
  providerSend = async () => { calls++; return { providerAccepted: true, appendedToSent: true, sentSync: "append" as const }; };
  const result = await sendEmail(admin, command({ html: `<p onclick="x">hi</p><script>x</script>` }));
  assert.equal(result.providerAccepted, true);
  assert.equal(calls, 1);
  assert.equal(completed, true);
  assert.equal(providerClosed, true);
  assert.equal(auditCalled, true);
  assert.equal(failed, false);
});

test("sending identity must match selected account", async () => {
  await assert.rejects(() => sendEmail(admin, command({ from: "other@example.com" })), /identity/);
});

test("provider failure handling marks ambiguous and does not auto-retry", async () => {
  providerClosed = false; failed = false; completed = false;
  let calls = 0;
  providerSend = async () => { calls++; throw new Error("SMTP timeout"); };
  await assert.rejects(() => sendEmail(admin, command({ idempotencyKey: "provider-fail" })), /SMTP timeout/);
  assert.equal(calls, 1);
  assert.equal(failed, true);
  assert.equal(completed, false);
  assert.equal(providerClosed, true);
});

test("provider partial acceptance is not reported as success", async () => {
  providerSend = async () => ({ providerAccepted: false, appendedToSent: false, sentSync: "none" as const });
  await assert.rejects(() => sendEmail(admin, command({ idempotencyKey: "partial" })), /acceptance/);
});

test("duplicate email prevention returns prior result without provider call", async () => {
  let calls = 0;
  providerSend = async () => { calls++; return { providerAccepted: true, appendedToSent: true, sentSync: "append" as const }; };
  beginResult = { state: "duplicate", result: { providerAccepted: true, appendedToSent: true, sentSync: "append" as const } };
  const result = await sendEmail(admin, command({ idempotencyKey: "duplicate" }));
  assert.equal(result.duplicate, true);
  assert.equal(calls, 0);
  beginResult = { state: "new" };
});

test("attachment validation rejects empty, oversized per-file, oversized total and too many files before provider", async () => {
  let calls = 0;
  providerSend = async () => { calls++; return { providerAccepted: true, appendedToSent: true, sentSync: "append" as const }; };
  await assert.rejects(() => sendEmail(admin, command({ attachments: [{ filename: "empty.txt", contentType: "text/plain", content: Buffer.alloc(0) }] })), /Empty attachments/);
  await assert.rejects(() => sendEmail(admin, command({ attachments: [{ filename: "big.bin", contentType: "application/octet-stream", content: Buffer.alloc(1_000_001) }] })), /per-file limit/);
  await assert.rejects(() => sendEmail(admin, command({ attachments: [{ filename: "a", contentType: "text/plain", content: Buffer.alloc(800_000) }, { filename: "b", contentType: "text/plain", content: Buffer.alloc(800_000) }, { filename: "c", contentType: "text/plain", content: Buffer.alloc(800_000) }] })), /total limit/);
  await assert.rejects(() => sendEmail(admin, command({ attachments: Array.from({ length: 11 }, (_, i) => ({ filename: `f${i}`, contentType: "text/plain", content: Buffer.from("x") })) })), /Too many attachments/);
  assert.equal(calls, 0);
});

test("retry of an in-flight or ambiguous send fails closed with 409 and never calls the provider", async () => {
  for (const prior of [undefined, { providerAccepted: false, appendedToSent: false, sentSync: "none" as const }]) {
    let called = false;
    providerSend = async () => {
      called = true;
      return { providerAccepted: true, appendedToSent: true, sentSync: "append" as const };
    };
    beginResult = { state: "duplicate", ...(prior ? { result: prior } : {}) };
    await assert.rejects(() => sendEmail(admin, command({ idempotencyKey: "ambiguous" })), (e: { status?: number; code?: string }) => e.status === 409 && e.code === "SEND_OUTCOME_UNKNOWN");
    assert.equal(called, false);
  }
  beginResult = { state: "new" };
});
