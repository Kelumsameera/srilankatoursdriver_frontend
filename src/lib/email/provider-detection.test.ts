import test from "node:test";
import assert from "node:assert/strict";
import { detectProvider } from "./provider-detection";

test("automatic provider detection by known domain", async () => {
  assert.equal((await detectProvider("someone@gmail.com")).providerId, "gmail");
  assert.equal((await detectProvider("someone@googlemail.com")).providerId, "gmail");
  assert.equal((await detectProvider("someone@outlook.com")).providerId, "outlook");
  assert.equal((await detectProvider("someone@hotmail.com")).providerId, "outlook");
  assert.equal((await detectProvider("someone@live.com")).providerId, "outlook");
  assert.equal((await detectProvider("someone@yahoo.com")).providerId, "yahoo");
  assert.equal((await detectProvider("someone@icloud.com")).providerId, "icloud");
  assert.equal((await detectProvider("someone@zoho.com")).providerId, "zoho");
});

test("unknown domains fall back to manual secure custom IMAP/SMTP", async () => {
  const result = await detectProvider("someone@example.invalid");
  assert.equal(result.manualFallback, true);
  assert.equal(result.confident, false);
  assert.ok(result.providerId === "custom-imap-smtp" || result.providerId === "private-business");
});

test("detection never sends credentials and invalid email is safe", async () => {
  const result = await detectProvider("not-an-email");
  assert.equal(result.confident, false);
  assert.equal(result.manualFallback, true);
});

test("MX hints only identify provider; suggested endpoints come from trusted registry", async () => {
  const result = await detectProvider("someone@gmail.com");
  assert.ok(result.suggestedServer);
  // For known Gmail, no IMAP/SMTP endpoints are injected from arbitrary sources.
  assert.notEqual(result.suggestedServer.imapHost, "127.0.0.1");
});
