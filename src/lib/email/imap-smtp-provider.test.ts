import test from "node:test";
import assert from "node:assert/strict";
import { GenericImapSmtpProvider } from "./imap-smtp-provider";
import type { MailServerEndpoints } from "./titan-provider";

const server: MailServerEndpoints = {
  imapHost: "imap.example.com",
  imapPort: 993,
  imapTlsMode: "tls" as const,
  smtpHost: "smtp.example.com",
  smtpPort: 465,
  smtpTlsMode: "tls" as const,
};

function provider(overrides: Partial<MailServerEndpoints> = {}) {
  return new GenericImapSmtpProvider({
    accountId: "acct-generic",
    emailAddress: "user@example.com",
    displayName: "User",
    password: "secret",
    appendSent: true,
    server: { ...server, ...overrides },
  });
}

test("generic IMAP/SMTP provider is universal, reuses hardened Titan base, and reports capabilities", () => {
  const p = provider();
  assert.equal(p.provider, "imap");
  assert.equal(p.capabilities.receiving, true);
  assert.equal(p.capabilities.sending, true);
  assert.equal(p.capabilities.customFolders, true);
  assert.equal(p.capabilities.attachments, true);
  assert.equal(p.capabilities.sentSync, "append");
});

test("generic provider rejects SSRF hosts, invalid ports, and insecure TLS", () => {
  assert.throws(() => provider({ imapHost: "127.0.0.1" }), /not permitted/);
  assert.throws(() => provider({ smtpHost: "169.254.169.254" }), /not permitted/);
  assert.throws(() => provider({ smtpHost: "localhost" }), /not permitted/);
  assert.throws(() => provider({ imapHost: "10.0.0.1" }), /not permitted/);
  assert.throws(() => provider({ imapHost: "::1" }), /not permitted/);
  assert.throws(() => provider({ imapTlsMode: "none" as never }), /TLS/);
  assert.throws(() => provider({ imapPort: 0 }), /invalid/);
  assert.throws(() => provider({ smtpPort: 25 }), /not permitted/);
});

test("supports SMTP STARTTLS on 587 only; rejects unsupported IMAP STARTTLS and mismatched pairings", () => {
  const p = provider({ smtpTlsMode: "starttls", smtpPort: 587 });
  assert.equal(p.provider, "imap");
  assert.throws(() => provider({ imapTlsMode: "starttls" as never }), /IMAP requires implicit TLS/);
  assert.throws(() => provider({ imapPort: 143 }), /not permitted/);
  assert.throws(() => provider({ smtpTlsMode: "tls", smtpPort: 587 }), /not permitted/);
  assert.throws(() => provider({ smtpTlsMode: "starttls", smtpPort: 465 }), /not permitted/);
});
