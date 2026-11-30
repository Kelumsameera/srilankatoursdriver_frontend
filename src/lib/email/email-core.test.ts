import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { safeHeaderValue, parseEmailAddresses, sanitizeEmailHtml, sanitizeOutgoingHtml, safeAttachmentFilename, safeContentType, htmlToText } from "./sanitize";
import { sanitizeHeaders, buildRawMime } from "./mime";
import { titanConfig } from "./env";
import { encryptSecret, decryptSecret, generateEmailEncryptionKey } from "./crypto";
import { hasEmailCapability, assertEmailCsrf, EmailModuleError, type EmailAdmin } from "./auth";
import { applyTemplateVariables } from "./templates";

test("XSS sanitization removes scripts, event handlers, unsafe links and tracking images", () => {
  const html = `<p onclick="alert(1)">Hi</p><script>alert(1)</script><a href="javascript:alert(1)">x</a><img src="https://evil.example/track.png" onerror="alert(1)"><iframe src="x"></iframe><form action="x"></form>`;
  const clean = sanitizeEmailHtml(html, { allowRemoteImages: false });
  assert.doesNotMatch(clean, /script|onclick|javascript:|onerror|iframe|form/i);
  assert.doesNotMatch(clean, /evil\.example\/track/);
  assert.match(clean, /data-remote-blocked/);
  assert.doesNotMatch(sanitizeOutgoingHtml(`<a href="javascript:alert(1)">x</a>`), /javascript:/i);
});

test("email header injection is prevented", () => {
  assert.equal(safeHeaderValue("Name\r\nBcc: evil@example.com"), "Name Bcc: evil@example.com");
  assert.throws(() => parseEmailAddresses("victim@example.com\r\nBcc:evil@example.com"));
  assert.throws(() => parseEmailAddresses("victim@example.com\nBcc:evil@example.com"));
  const headers = sanitizeHeaders({ "X-Test": "ok\r\nBcc:evil@example.com", "X-Bad\r\nName": "x", "Bcc": "evil@example.com", "Content-Type": "text/html" });
  assert.deepEqual(headers, { "X-Test": "ok Bcc:evil@example.com" });
});

test("safe attachment filename and MIME type", () => {
  assert.equal(safeAttachmentFilename("../../a\r\nb.exe"), "a_b.exe");
  assert.equal(safeContentType("text/html; charset=utf-8"), "application/octet-stream");
  assert.equal(safeContentType("image/svg+xml"), "application/octet-stream");
  assert.equal(safeContentType("application/pdf"), "application/pdf");
});

test("RFC MIME raw output preserves threading and does not inject headers", async () => {
  const raw = await buildRawMime({
    from: { address: "info@srilankatoursdriver.com", name: "Sri Lanka Tours Driver" },
    to: [{ address: "guest@example.com" }],
    subject: "Re: test\r\nBcc:evil@example.com",
    text: "hello",
    html: `<p onclick="x">hello</p><script>x</script>`,
    inReplyTo: "<a@example.com>\r\nX-Evil: 1",
    references: ["<a@example.com>"],
  });
  const text = raw.toString("utf8");
  assert.match(text, /Subject: Re: test Bcc:evil@example\.com/);
  assert.doesNotMatch(text, /(^|\n)Bcc:/i);
  assert.doesNotMatch(text, /<script/i);
  assert.doesNotMatch(text, /onclick/i);
  assert.match(text, /In-Reply-To: <a@example\.com> X-Evil: 1/);
  assert.match(text, /References: <a@example.com>/);
});

test("SSRF prevention restricts Titan mail hosts", () => {
  const previous = process.env.TITAN_IMAP_HOST;
  process.env.TITAN_IMAP_HOST = "evil.example";
  try {
    assert.throws(() => titanConfig(), /approved Titan endpoint/);
  } finally {
    if (previous === undefined) delete process.env.TITAN_IMAP_HOST;
    else process.env.TITAN_IMAP_HOST = previous;
  }
});

test("AES-256-GCM encrypt/decrypt, generated key, tamper rejection and key rotation", () => {
  const previousKey = process.env.EMAIL_ENCRYPTION_KEY;
  const previousKeys = process.env.EMAIL_ENCRYPTION_KEY_PREVIOUS;
  const keyA = generateEmailEncryptionKey();
  const keyB = randomBytes(32).toString("base64");
  process.env.EMAIL_ENCRYPTION_KEY = keyA;
  delete process.env.EMAIL_ENCRYPTION_KEY_PREVIOUS;
  try {
    const encrypted = encryptSecret("secret");
    assert.notEqual(encrypted, "secret");
    assert.equal(decryptSecret(encrypted), "secret");
    const payload = JSON.parse(Buffer.from(encrypted, "base64").toString("utf8")) as { iv: string; tag: string; ciphertext: string; keyId: string };
    assert.ok(payload.iv && payload.tag && payload.ciphertext && payload.keyId);
    payload.ciphertext = `${payload.ciphertext.slice(0, -1)}${payload.ciphertext.endsWith("A") ? "B" : "A"}`;
    assert.throws(() => decryptSecret(Buffer.from(JSON.stringify(payload), "utf8").toString("base64")));
    process.env.EMAIL_ENCRYPTION_KEY = keyB;
    process.env.EMAIL_ENCRYPTION_KEY_PREVIOUS = keyA;
    assert.equal(decryptSecret(encrypted), "secret");
  } finally {
    if (previousKey === undefined) delete process.env.EMAIL_ENCRYPTION_KEY; else process.env.EMAIL_ENCRYPTION_KEY = previousKey;
    if (previousKeys === undefined) delete process.env.EMAIL_ENCRYPTION_KEY_PREVIOUS; else process.env.EMAIL_ENCRYPTION_KEY_PREVIOUS = previousKeys;
  }
});

const admin = (permissions: string[], extra: Partial<EmailAdmin> = {}): EmailAdmin => ({ id: "u1", name: "Admin", email: "admin@example.com", permissions, ...extra });

test("email-specific authorization separates read, manage, send, delete, credentials, templates, signatures, sync and AI", () => {
  const readOnly = admin(["contacts:read"]);
  assert.equal(hasEmailCapability(readOnly, "email:read"), true);
  assert.equal(hasEmailCapability(readOnly, "email:send"), false);
  assert.equal(hasEmailCapability(readOnly, "email:delete"), false);
  assert.equal(hasEmailCapability(readOnly, "email:credentials"), false);

  const contactsUpdate = admin(["contacts:update"]);
  assert.equal(hasEmailCapability(contactsUpdate, "email:manage"), true);
  assert.equal(hasEmailCapability(contactsUpdate, "email:send"), false);
  assert.equal(hasEmailCapability(contactsUpdate, "email:credentials"), false);

  const sender = admin(["email:send"]);
  assert.equal(hasEmailCapability(sender, "email:send"), true);
  assert.equal(hasEmailCapability(sender, "email:read"), false);

  const superAdmin = admin(["*"]);
  assert.equal(hasEmailCapability(superAdmin, "email:credentials"), true);
  assert.equal(hasEmailCapability(superAdmin, "email:delete"), true);

  const emailAdmin = admin(["email:*"]);
  assert.equal(hasEmailCapability(emailAdmin, "email:send"), true);
});

test("explicitly authorized administrators via environment allowlist", () => {
  const name = "EMAIL_SEND_USER_IDS";
  const previous = process.env[name];
  process.env[name] = "u1";
  try {
    assert.equal(hasEmailCapability(admin([]), "email:send"), true);
  } finally {
    if (previous === undefined) delete process.env[name]; else process.env[name] = previous;
  }
});

test("CSRF protection", () => {
  const base = { method: "POST", url: "https://www.srilankabesttourdriverandguide.com/api/admin/email/accounts", headers: new Headers({ origin: "https://www.srilankabesttourdriverandguide.com", host: "www.srilankabesttourdriverandguide.com", "x-requested-with": "sltd-admin-email", "sec-fetch-site": "same-origin" }) } as Request;
  assert.doesNotThrow(() => assertEmailCsrf(base));
  assert.throws(() => assertEmailCsrf({ ...base, headers: new Headers() } as Request), EmailModuleError);
  assert.throws(() => assertEmailCsrf({ ...base, headers: new Headers({ origin: "https://evil.example", host: "www.srilankabesttourdriverandguide.com", "x-requested-with": "x" }) } as Request), EmailModuleError);
  assert.throws(() => assertEmailCsrf({ ...base, headers: new Headers({ host: "www.srilankabesttourdriverandguide.com", "x-requested-with": "x", "sec-fetch-site": "cross-site" }) } as Request), EmailModuleError);
});

test("safe template variables are allow-listed and escaped", () => {
  const result = applyTemplateVariables({ subject: "Hello {{customerName}}", html: `<p>{{customerName}} {{bookingReference}} {{unknown}}</p>`, text: "{{customerName}}" }, { customerName: `<img src=x onerror=1>`, bookingReference: "B-1", unknown: "x" });
  assert.match(result.html, /&lt;img/);
  assert.doesNotMatch(result.html, /<img/);
  assert.match(result.html, /B-1/);
  assert.match(result.html, /\{\{unknown\}\}/);
});

test("plain text alternative extraction", () => {
  assert.equal(htmlToText("<p>Hello&nbsp;<b>world</b></p>"), "Hello world");
});
