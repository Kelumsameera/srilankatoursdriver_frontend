import test from "node:test";
import assert from "node:assert/strict";
import {
  assertSafeMailHost,
  isPrivateOrReservedIPv4,
  isPrivateOrReservedIPv6,
  isUnsafeIpAddress,
  validateMailServerEndpoint,
  assertSecureTlsMode,
  resolveSafeAddresses,
} from "./network-security";

const blockedHosts = [
  "localhost", "LOCALHOST", "127.0.0.1", "127.0.0.2", "0.0.0.0", "::1", "[::1]", "::",
  "10.0.0.1", "10.255.255.255", "172.16.0.1", "172.31.255.255", "192.168.0.1", "192.168.255.255",
  "169.254.169.254", "169.254.0.1", "100.64.0.1", "100.127.255.255",
  "metadata.google.internal", "metadata", "kubernetes.default.svc",
  "fe80::1", "[fe80::1]", "fc00::1", "fd00::1", "ff02::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1",
  "localhost.localdomain", "foo.local", "bar.internal", "host.lan",
];

test("SSRF prevention blocks localhost, private, loopback, link-local, metadata, reserved IPv4 and IPv6", () => {
  for (const host of blockedHosts) {
    assert.throws(() => assertSafeMailHost(host), /not permitted|invalid|required/i, `should block ${host}`);
  }
});

test("SSRF prevention blocks scheme/path/credential embedding", () => {
  assert.throws(() => assertSafeMailHost("http://imap.example.com"), /bare hostname/i);
  assert.throws(() => assertSafeMailHost("imap.example.com/extra"), /bare hostname/i);
  assert.throws(() => assertSafeMailHost("user@imap.example.com"), /bare hostname/i);
});

test("public hosts are allowed", () => {
  assertSafeMailHost("imap.titan.email");
  assertSafeMailHost("outlook.office365.com");
  assertSafeMailHost("1.1.1.1");
  assertSafeMailHost("2606:4700:4700::1111");
});

test("IPv4 reserved ranges", () => {
  assert.equal(isPrivateOrReservedIPv4("127.0.0.1"), true);
  assert.equal(isPrivateOrReservedIPv4("10.1.2.3"), true);
  assert.equal(isPrivateOrReservedIPv4("172.20.1.1"), true);
  assert.equal(isPrivateOrReservedIPv4("172.32.0.1"), false);
  assert.equal(isPrivateOrReservedIPv4("192.168.1.1"), true);
  assert.equal(isPrivateOrReservedIPv4("8.8.8.8"), false);
  assert.equal(isPrivateOrReservedIPv4("169.254.169.254"), true);
  assert.equal(isPrivateOrReservedIPv4("224.0.0.1"), true);
  assert.equal(isPrivateOrReservedIPv4("240.0.0.1"), true);
});

test("IPv6 reserved ranges and IPv4-mapped IPv6", () => {
  assert.equal(isPrivateOrReservedIPv6("::1"), true);
  assert.equal(isPrivateOrReservedIPv6("::"), true);
  assert.equal(isPrivateOrReservedIPv6("fe80::1"), true);
  assert.equal(isPrivateOrReservedIPv6("fc00::1"), true);
  assert.equal(isPrivateOrReservedIPv6("fd12::1"), true);
  assert.equal(isPrivateOrReservedIPv6("ff02::1"), true);
  assert.equal(isPrivateOrReservedIPv6("::ffff:127.0.0.1"), true);
  assert.equal(isPrivateOrReservedIPv6("::ffff:10.0.0.1"), true);
  assert.equal(isPrivateOrReservedIPv6("::ffff:8.8.8.8"), false);
  assert.equal(isPrivateOrReservedIPv6("2606:4700:4700::1111"), false);
  assert.equal(isUnsafeIpAddress("not-an-ip"), true);
});

test("secure TLS required; no plaintext; no disabling certificate validation", () => {
  assert.equal(assertSecureTlsMode("tls", "imap"), "tls");
  assert.equal(assertSecureTlsMode("starttls", "smtp"), "starttls");
  assert.throws(() => assertSecureTlsMode("none", "imap"), /TLS/);
  assert.throws(() => assertSecureTlsMode("plain", "smtp"), /TLS/);
  assert.throws(() => assertSecureTlsMode("", "imap"), /TLS/);
  assert.throws(() => assertSecureTlsMode("starttls", "imap"), /IMAP requires implicit TLS/);
});

test("validate secure IMAP 993 / SMTP 465|587 endpoints on public hosts", () => {
  assert.deepEqual(
    validateMailServerEndpoint({ host: "imap.example.com", port: 993, tlsMode: "tls", kind: "imap" }),
    { host: "imap.example.com", port: 993, tlsMode: "tls" },
  );
  assert.equal(validateMailServerEndpoint({ host: "smtp.example.com", port: 587, tlsMode: "starttls", kind: "smtp" }).tlsMode, "starttls");
  assert.throws(() => validateMailServerEndpoint({ host: "smtp.example.com", port: 25, tlsMode: "starttls", kind: "smtp" }), /not permitted/);
  assert.throws(() => validateMailServerEndpoint({ host: "smtp.example.com", port: 465, tlsMode: "none", kind: "smtp" }), /TLS/);
  assert.throws(() => validateMailServerEndpoint({ host: "127.0.0.1", port: 993, tlsMode: "tls", kind: "imap" }), /not permitted/);
});

test("DNS rebinding protection validates every resolved address", async () => {
  // Public literal resolves to itself and passes.
  assert.deepEqual(await resolveSafeAddresses("1.1.1.1"), ["1.1.1.1"]);
  // Private literal is rejected.
  await assert.rejects(() => resolveSafeAddresses("127.0.0.1"), /not permitted/);
  // Non-resolvable host is rejected.
  await assert.rejects(() => resolveSafeAddresses("nonexistent.invalid"), /not permitted|did not resolve/);
});
