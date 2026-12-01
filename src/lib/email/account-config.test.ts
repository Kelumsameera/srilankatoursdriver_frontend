import test from "node:test";
import assert from "node:assert/strict";
import { validateAccountConfig } from "./account-config";

const base = { emailAddress: "Owner@Example.com", password: "pw-secret-123", imapServer: { host: "imap.example.com", port: 993 }, smtpServer: { host: "smtp.example.com", port: 587 } };

test("generic account config normalizes email and infers STARTTLS for 587", () => {
  const c = validateAccountConfig(base);
  assert.equal(c.emailAddress, "owner@example.com");
  assert.equal(c.server.smtpTlsMode, "starttls");
  assert.equal(c.server.imapTlsMode, "tls");
  assert.equal(c.imapUsername, "owner@example.com");
});

test("separate SMTP credentials are carried only when enabled and required when enabled", () => {
  const c = validateAccountConfig({ ...base, smtpServer: { ...base.smtpServer, username: "relay-user", useSeparateCredentials: true, password: "smtp-pw" } });
  assert.equal(c.server.useSeparateSmtpCredentials, true);
  assert.equal(c.server.smtpUsername, "relay-user");
  assert.equal(c.server.smtpPassword, "smtp-pw");
  assert.throws(() => validateAccountConfig({ ...base, smtpServer: { ...base.smtpServer, useSeparateCredentials: true } }), /SMTP\) password is required/);
  assert.equal(validateAccountConfig(base).server.useSeparateSmtpCredentials, undefined);
});

test("rejects SSRF hosts, IMAP 143, insecure SMTP pairings and missing passwords with 400, never echoing secrets", () => {
  const bad = [
    { ...base, imapServer: { host: "127.0.0.1", port: 993 } },
    { ...base, imapServer: { host: "imap.example.com", port: 143 } },
    { ...base, smtpServer: { host: "smtp.example.com", port: 25 } },
    { ...base, smtpServer: { host: "smtp.example.com", port: 465, tlsMode: "starttls" } },
    { ...base, smtpServer: { host: "169.254.169.254", port: 465 } },
    { ...base, password: "" },
    { ...base, emailAddress: "a@b\r\nBcc: x@y.com" },
  ];
  for (const input of bad) {
    assert.throws(() => validateAccountConfig(input), (e: { status?: number; message: string }) => e.status === 400 && !e.message.includes("pw-secret-123"));
  }
});

test("header injection in display name / usernames is neutralized", () => {
  const c = validateAccountConfig({ ...base, displayName: "Evil\r\nBcc: x@y.com", imapServer: { ...base.imapServer, username: "u\r\nX: y" } });
  assert.ok(!/[\r\n]/.test(c.displayName));
  assert.ok(!/[\r\n]/.test(c.imapUsername));
});
