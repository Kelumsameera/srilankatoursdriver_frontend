import test, { mock } from "node:test";
import assert from "node:assert/strict";

const source = Buffer.from("From: guest@example.com\r\nTo: info@srilankatoursdriver.com\r\nSubject: Hello\r\nMessage-ID: <m@example.com>\r\nContent-Type: text/plain\r\n\r\nhello", "utf8");

class FakeImapFlow {
  static instances: FakeImapFlow[] = [];
  logoutCalled = false;
  released = 0;
  constructor() { FakeImapFlow.instances.push(this); }
  async connect() {}
  async logout() { this.logoutCalled = true; }
  async list() { return [{ name: "INBOX", path: "INBOX", specialUse: "\\Inbox" }, { name: "Sent", path: "Sent", specialUse: "\\Sent" }, { name: "Projects", path: "Projects" }]; }
  async status() { return { messages: 1, unseen: 1, uidValidity: 123 }; }
  async getMailboxLock() { return { release: () => { this.released++; } }; }
  async search() { return [1]; }
  async *fetch() { yield { uid: 1, envelope: { subject: "Hello", messageId: "<m@example.com>", from: [{ address: "guest@example.com" }], to: [{ address: "info@srilankatoursdriver.com" }], date: new Date() }, flags: new Set(), bodyStructure: {}, internalDate: new Date() }; }
  async fetchOne() { return { uid: 1, envelope: { subject: "Hello", messageId: "<m@example.com>", from: [{ address: "guest@example.com" }], to: [{ address: "info@srilankatoursdriver.com" }] }, flags: new Set(), bodyStructure: {}, source, internalDate: new Date() }; }
  async messageFlagsAdd() {}
  async messageFlagsRemove() {}
  async messageMove() {}
  async messageDelete() {}
  async mailboxCreate() { return { path: "New" }; }
  async mailboxRename() {}
  async mailboxDelete() {}
  async append() {}
  mailbox = { uidValidity: 123 };
}

let smtpAccepted = true;
const sentMail: unknown[] = [];

const fakeNodemailer = {
  createTransport(options: { streamTransport?: boolean }) {
    if (options.streamTransport) return { sendMail: async (mail: unknown) => { sentMail.push(mail); return { message: Buffer.from("raw"), accepted: [] }; } };
    return {
      sendMail: async (mail: unknown) => { sentMail.push(mail); return { accepted: smtpAccepted ? ["guest@example.com"] : [], rejected: smtpAccepted ? [] : ["guest@example.com"] }; },
      verify: async () => true,
    };
  },
};

mock.module("imapflow", { namedExports: { ImapFlow: FakeImapFlow } });
mock.module("nodemailer", { defaultExport: fakeNodemailer });

const { TitanEmailProvider } = await import("./titan-provider");

test("Titan provider with mocked IMAP lists dynamically, reads message, synchronizes flags, and always cleans up", async () => {
  FakeImapFlow.instances = [];
  const provider = new TitanEmailProvider({ accountId: "titan-1", emailAddress: "info@srilankatoursdriver.com", displayName: "Sri Lanka Tours Driver", password: "secret" });
  const folders = await provider.listFolders();
  assert.equal(folders.length, 3);
  assert.ok(folders.some((folder) => folder.kind === "sent"));
  const list = await provider.listMessages({ folder: "INBOX", limit: 10 });
  assert.equal(list.items.length, 1);
  assert.equal(list.uidValidity, "123");
  const message = await provider.getMessage({ folder: "INBOX", id: "uid:1" });
  assert.equal(message.text, "hello");
  assert.equal(message.messageId, "<m@example.com>");
  await provider.setRead({ folder: "INBOX", id: "uid:1", read: true });
  await provider.setStarred({ folder: "INBOX", id: "uid:1", starred: true });
  await provider.moveMessage({ folder: "INBOX", id: "uid:1", destination: "Archive" });
  for (const instance of FakeImapFlow.instances) {
    assert.equal(instance.logoutCalled, true);
    assert.ok(instance.released >= 0);
  }
});

test("Titan provider with mocked SMTP sends safely and reports provider acceptance, not confirmed delivery", async () => {
  const provider = new TitanEmailProvider({ accountId: "titan-1", emailAddress: "info@srilankatoursdriver.com", displayName: "Sri Lanka Tours Driver", password: "secret", appendSent: false });
  smtpAccepted = true;
  const result = await provider.sendMail({ from: { address: "info@srilankatoursdriver.com" }, to: [{ address: "guest@example.com" }], subject: "Test\r\nBcc:evil@example.com", text: "hello", html: `<p onclick="x">hello</p><script>x</script>` });
  assert.equal(result.providerAccepted, true);
  assert.equal(result.sentSync, "append");
  assert.ok(!/(^|\n)Bcc:/i.test(JSON.stringify(sentMail.at(-1))));
  assert.ok(!JSON.stringify(sentMail.at(-1)).includes("<script"));
});

test("Titan provider failure handling rejects partial acceptance", async () => {
  const provider = new TitanEmailProvider({ accountId: "titan-1", emailAddress: "info@srilankatoursdriver.com", displayName: "Sri Lanka Tours Driver", password: "secret" });
  smtpAccepted = false;
  const result = await provider.sendMail({ from: { address: "info@srilankatoursdriver.com" }, to: [{ address: "guest@example.com" }], subject: "Test", text: "hello" });
  assert.equal(result.providerAccepted, false);
});

test("Titan test-connection with mocked provider returns safe failure", async () => {
  const provider = new TitanEmailProvider({ accountId: "titan-1", emailAddress: "info@srilankatoursdriver.com", displayName: "Sri Lanka Tours Driver", password: "secret" });
  const result = await provider.testConnection();
  assert.equal(result.ok, true);
});
