import test, { mock } from "node:test";
import assert from "node:assert/strict";

process.env.GOOGLE_CLIENT_ID = "test-client";
process.env.GOOGLE_CLIENT_SECRET = "test-secret";
process.env.GOOGLE_REDIRECT_URI = "https://www.srilankabesttourdriverandguide.com/api/admin/email/oauth/google/callback";

class FakeOAuth2Client {
  constructor() {}
  setCredentials() {}
  async getAccessToken() { return { token: "access" }; }
}

mock.module("google-auth-library", { namedExports: { OAuth2Client: FakeOAuth2Client, CodeChallengeMethod: { S256: "S256" } } });

const { GmailEmailProvider } = await import("./gmail-provider");

function gmailMessage() {
  return {
    id: "m1",
    threadId: "t1",
    labelIds: ["INBOX", "UNREAD"],
    snippet: "hello",
    internalDate: "0",
    payload: {
      mimeType: "text/plain",
      headers: [
        { name: "Subject", value: "Hello" },
        { name: "From", value: "guest@example.com" },
        { name: "To", value: "srilankatoursdriver@gmail.com" },
        { name: "Message-ID", value: "<m@example.com>" },
        { name: "In-Reply-To", value: "<a@example.com>" },
        { name: "References", value: "<a@example.com>" },
      ],
      body: { data: Buffer.from("hello").toString("base64url") },
      parts: [],
    },
  };
}

test("Gmail provider with mocked Gmail API reads independently, syncs labels, and sends raw MIME", async () => {
  const calls: { url: string; init?: { method?: string; body?: string } }[] = [];
  const fetchMock = mock.method(globalThis, "fetch", async (url: string | URL | Request, init?: RequestInit) => {
    const target = String(url);
    calls.push({ url: target, init: { method: init?.method, body: typeof init?.body === "string" ? init.body : undefined } });
    if (target.endsWith("/labels") && (init?.method === undefined || init?.method === "GET")) return json({ labels: [{ id: "INBOX", name: "INBOX" }, { id: "SENT", name: "SENT" }] });
    if (target.includes("/labels/")) return json({ id: target.split("/labels/").pop(), name: target.split("/labels/").pop() });
    if (target.includes("/messages?")) return json({ messages: [{ id: "m1" }], resultSizeEstimate: 1 });
    if (target.includes("/messages/m1?format=full")) return json(gmailMessage());
    if (target.includes("/messages/send")) return json({ id: "sent1", threadId: "t1", labelIds: ["SENT"] });
    if (target.includes("/messages/m1/modify")) return json({});
    if (target.includes("/messages/m1/trash")) return json({});
    if (target.includes("/profile")) return json({ emailAddress: "srilankatoursdriver@gmail.com" });
    return json({});
  });
  try {
    const provider = new GmailEmailProvider({ accountId: "gmail-1", emailAddress: "srilankatoursdriver@gmail.com", displayName: "Sri Lanka Tours Driver", refreshToken: "refresh" });
    const folders = await provider.listFolders();
    assert.ok(folders.some((folder) => folder.kind === "sent"));
    const list = await provider.listMessages({ folder: "INBOX", limit: 10 });
    assert.equal(list.items.length, 1);
    const message = await provider.getMessage({ folder: "INBOX", id: "m1" });
    assert.equal(message.text, "hello");
    assert.equal(message.threadId, "t1");
    assert.equal(message.references[0], "<a@example.com>");
    await provider.setRead({ folder: "INBOX", id: "m1", read: true });
    await provider.trashMessage({ folder: "INBOX", id: "m1" });
    const sent = await provider.sendMail({ from: { address: "srilankatoursdriver@gmail.com" }, to: [{ address: "guest@example.com" }], subject: "Test", text: "hello", threadId: "t1" });
    assert.equal(sent.providerAccepted, true);
    assert.equal(sent.appendedToSent, true);
    const sendCall = calls.find((call) => call.url.includes("/messages/send"));
    assert.ok(sendCall?.init?.body?.includes("raw"));
    assert.ok(calls.every((call) => !call.url.includes("smtp")));
    assert.equal((await provider.testConnection()).ok, true);
  } finally {
    fetchMock.mock.restore();
  }
});

test("Gmail provider failure handling rejects API errors", async () => {
  const fetchMock = mock.method(globalThis, "fetch", async () => new Response("no", { status: 500 }));
  try {
    const provider = new GmailEmailProvider({ accountId: "gmail-1", emailAddress: "srilankatoursdriver@gmail.com", displayName: "x", refreshToken: "r" });
    await assert.rejects(() => provider.listMessages({ folder: "INBOX" }), /Gmail API request failed/);
    assert.equal((await provider.testConnection()).ok, false);
  } finally {
    fetchMock.mock.restore();
  }
});

function json(value: unknown) { return new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" } }); }
