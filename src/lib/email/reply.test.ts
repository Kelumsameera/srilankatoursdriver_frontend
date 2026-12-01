import test, { mock } from "node:test";
import assert from "node:assert/strict";
import type { EmailMessage } from "./types";

const account = { _id: "acct1", provider: "titan" as const, emailAddress: "info@srilankatoursdriver.com", displayName: "Sri Lanka Tours Driver", status: "connected" as const, createdAt: new Date(), updatedAt: new Date() };

const original: EmailMessage = {
  id: "uid:1",
  accountId: "acct1",
  provider: "titan",
  folder: "INBOX",
  messageId: "<orig@example.com>",
  threadId: "thread1",
  subject: "Question",
  from: [{ address: "guest@example.com", name: "Guest" }],
  to: [{ address: "info@srilankatoursdriver.com" }],
  cc: [{ address: "other@example.com" }],
  date: new Date(0).toISOString(),
  snippet: "hello",
  html: "<p>hello</p>",
  text: "hello",
  read: true,
  starred: false,
  hasAttachments: true,
  attachments: [{ id: "att-0", filename: "file.txt", contentType: "text/plain", size: 4, inline: false }],
  labels: [],
  references: ["<a@example.com>"],
};

interface CapturedCommand {
  from: { address: string; name?: string };
  to: unknown;
  cc: string[];
  subject: string;
  inReplyTo?: string;
  references: string[];
  threadId?: string;
  text: string;
  html?: string;
  confirmed: boolean;
  idempotencyKey: string;
  attachments: { filename: string }[];
}

let sentCommands: CapturedCommand[] = [];

function lastCommand(): CapturedCommand {
  const command = sentCommands[sentCommands.length - 1];
  if (!command) throw new Error("no command captured");
  return command;
}
let providerAttachmentDownloaded = false;

mock.module(new URL("./accounts.ts", import.meta.url).href, { namedExports: { requireAccount: async () => account, getAccountDocument: async (id: string) => (id === account._id ? { ...account, ownerId: "u1" } : null) } });
mock.module(new URL("./provider-factory.ts", import.meta.url).href, { namedExports: { createProviderForAccount: async () => ({
  getMessage: async () => original,
  getAttachment: async () => { providerAttachmentDownloaded = true; return { id: "att-0", filename: "file.txt", contentType: "text/plain", size: 4, inline: false, content: Buffer.from("data") }; },
  close: async () => {},
}) } });
mock.module(new URL("./send.ts", import.meta.url).href, { namedExports: { sendEmail: async (_admin: unknown, command: unknown) => { sentCommands.push(command as CapturedCommand); return { providerAccepted: true }; } } });

const { replyToMessage, forwardMessage } = await import("./reply");
const { resendMessage } = await import("./resend");
const admin = { id: "u1", name: "Admin", email: "admin@example.com", permissions: ["email:send"] };

test("reply preserves threading, defaults to receiving account and reply-all excludes self", async () => {
  sentCommands = [];
  await replyToMessage(admin, { accountId: "acct1", messageId: "uid:1", body: "reply", confirmed: true, idempotencyKey: "r1" });
  let cmd = lastCommand();
  assert.equal(cmd.from.address, "info@srilankatoursdriver.com");
  assert.deepEqual(cmd.to, ["guest@example.com"]);
  assert.equal(cmd.subject, "Re: Question");
  assert.equal(cmd.inReplyTo, "<orig@example.com>");
  assert.deepEqual(cmd.references, ["<a@example.com>", "<orig@example.com>"]);
  assert.equal(cmd.threadId, "thread1");
  assert.match(cmd.text, /reply/);

  await replyToMessage(admin, { accountId: "acct1", messageId: "uid:1", body: "reply all", replyAll: true, confirmed: true, idempotencyKey: "r2" });
  cmd = lastCommand();
  assert.ok(!cmd.cc.includes("info@srilankatoursdriver.com"));
  assert.ok(cmd.cc.includes("other@example.com"));
});

test("forward sends to new recipients, includes original data and original attachments", async () => {
  sentCommands = [];
  providerAttachmentDownloaded = false;
  await forwardMessage(admin, { accountId: "acct1", messageId: "uid:1", to: "new@example.com", note: "fyi", confirmed: true, idempotencyKey: "f1" });
  const cmd = lastCommand();
  assert.deepEqual(cmd.to, "new@example.com");
  assert.equal(cmd.subject, "Fwd: Question");
  assert.match(cmd.text, /Forwarded message/);
  assert.equal(cmd.attachments.length, 1);
  assert.equal(cmd.attachments[0].filename, "file.txt");
  assert.equal(providerAttachmentDownloaded, true);
});

test("resend re-sends provider message with fresh confirmation and no invented attachments", async () => {
  sentCommands = [];
  await resendMessage(admin, { accountId: "acct1", messageId: "uid:1", folder: "Sent", confirmed: true, idempotencyKey: "resend1" });
  const cmd = lastCommand();
  assert.equal(cmd.subject, "Question");
  assert.equal(cmd.html, "<p>hello</p>");
  assert.deepEqual(cmd.to, original.to);
  assert.equal(cmd.confirmed, true);
  assert.equal(cmd.idempotencyKey, "resend1");
  assert.equal(cmd.attachments.length, 1);
});
