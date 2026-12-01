import test, { mock } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";

/** Captures the options the real provider code hands to ImapFlow / Nodemailer. */
const imapOptions: Record<string, unknown>[] = [];
const smtpOptions: Record<string, unknown>[] = [];

class FakeImapFlow {
  constructor(options: Record<string, unknown>) { imapOptions.push(options); }
  async connect() {}
  async list() { return []; }
  async logout() {}
}
mock.module("imapflow", { namedExports: { ImapFlow: FakeImapFlow } });
mock.module("nodemailer", { defaultExport: { createTransport: (options: Record<string, unknown>) => { smtpOptions.push(options); return { verify: async () => true, sendMail: async () => ({ accepted: ["x@example.com"], rejected: [], messageId: "<m@x>" }) }; } } });

const security = await import("./network-security");
const { GenericImapSmtpProvider } = await import("./imap-smtp-provider");

const dns: Record<string, string[]> = {
  "imap.public.test": ["93.184.216.34"],
  "smtp.public.test": ["93.184.216.35"],
  "rebind.test": ["93.184.216.34", "127.0.0.1"],
  "meta.test": ["169.254.169.254"],
  "mapped.test": [],
};
const dns6: Record<string, string[]> = { "mapped.test": ["::ffff:10.0.0.1"] };
security.setMailDnsResolversForTesting(async (h) => dns[h] ?? [], async (h) => dns6[h] ?? []);

function provider(server: Partial<{ imapHost: string; smtpHost: string; smtpPort: number; smtpTlsMode: "tls" | "starttls" }> = {}) {
  return new GenericImapSmtpProvider({
    accountId: "a", emailAddress: "u@public.test", displayName: "U", password: "pw",
    server: { imapHost: "imap.public.test", imapPort: 993, imapTlsMode: "tls", smtpHost: "smtp.public.test", smtpPort: 465, smtpTlsMode: "tls", ...server },
  });
}

test("IMAP and SMTP sockets connect to the pinned validated IP while TLS verifies the original hostname", async () => {
  imapOptions.length = 0; smtpOptions.length = 0;
  const result = await provider().testConnection();
  assert.equal(result.ok, true);
  const imap = imapOptions[0]!;
  assert.equal(imap.host, "93.184.216.34");
  assert.equal(imap.servername, "imap.public.test");
  assert.equal(imap.secure, true);
  assert.equal((imap.tls as { rejectUnauthorized: boolean; servername: string }).rejectUnauthorized, true);
  assert.equal((imap.tls as { servername: string }).servername, "imap.public.test");
  const smtp = smtpOptions[0]!;
  assert.equal(smtp.host, "93.184.216.35");
  assert.equal(smtp.secure, true);
  assert.equal((smtp.tls as { servername: string; rejectUnauthorized: boolean }).servername, "smtp.public.test");
  assert.equal((smtp.tls as { rejectUnauthorized: boolean }).rejectUnauthorized, true);
});

test("SMTP 587 uses mandatory STARTTLS (requireTLS) and never opportunistic/plaintext", async () => {
  smtpOptions.length = 0;
  await provider({ smtpPort: 587, smtpTlsMode: "starttls" }).testConnection();
  const smtp = smtpOptions[0]!;
  assert.equal(smtp.secure, false);
  assert.equal(smtp.requireTLS, true);
  assert.equal(smtp.ignoreTLS, false);
  assert.equal(smtp.opportunisticTLS, false);
  assert.equal(net.isIP(String(smtp.host)), 4);
});

test("DNS rebinding / metadata / IPv4-mapped IPv6 answers fail closed before any transport is created", async () => {
  for (const host of ["rebind.test", "meta.test", "mapped.test", "unresolvable.test"]) {
    imapOptions.length = 0;
    const result = await provider({ imapHost: host }).testConnection();
    assert.equal(result.ok, false, host);
    assert.equal(imapOptions.length, 0, `no IMAP socket for ${host}`);
  }
  smtpOptions.length = 0;
  await assert.rejects(() => security.pinMailDestination("rebind.test"), /non-permitted/);
  assert.equal(smtpOptions.length, 0);
});

test("pinMailDestination returns an IP literal so transports perform no second DNS lookup", async () => {
  const pinned = await security.pinMailDestination("imap.public.test");
  assert.deepEqual(pinned, { address: "93.184.216.34", family: 4, servername: "imap.public.test" });
  await assert.rejects(() => security.pinMailDestination("10.1.2.3"), /not permitted/);
  await assert.rejects(() => security.pinMailDestination("[::1]"), /not permitted/);
});

test("safeMailLookup blocks a real socket to a rebinding host and supports { all: true }", async () => {
  const err = await new Promise<Error | null>((resolve) => {
    const socket = net.connect({ host: "rebind.test", port: 9, lookup: security.safeMailLookup });
    socket.on("error", (e) => resolve(e));
    socket.on("connect", () => { socket.destroy(); resolve(null); });
  });
  assert.match(String(err?.message), /non-permitted/);
  const all = await new Promise<unknown>((resolve, reject) =>
    (security.safeMailLookup as unknown as (h: string, o: { all: boolean }, cb: (e: Error | null, a: unknown) => void) => void)("imap.public.test", { all: true }, (e, a) => (e ? reject(e) : resolve(a))),
  );
  assert.deepEqual(all, [{ address: "93.184.216.34", family: 4 }]);
});
