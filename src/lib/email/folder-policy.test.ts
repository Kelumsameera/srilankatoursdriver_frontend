import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { imapFolderKind, isUserFolder, requireMutableFolder, validateFolderName } from "./folder-policy";
import type { EmailFolder, EmailProviderCapabilities } from "./types";

const caps = (over: Partial<EmailProviderCapabilities> = {}) => ({ customFolders: true, labels: false, ...over }) as EmailProviderCapabilities;
const folder = (id: string, kind: EmailFolder["kind"], name = id): EmailFolder => ({ id, name, path: id, kind, total: 0, unread: 0 });

describe("imapFolderKind", () => {
  it("prefers RFC 6154 SPECIAL-USE over the folder name", () => {
    assert.equal(imapFolderKind("Gesendet", "\\Sent"), "sent");
    assert.equal(imapFolderKind("Papierkorb", "\\Trash"), "trash");
    assert.equal(imapFolderKind("Werbung", "\\Junk"), "spam");
    assert.equal(imapFolderKind("[Gmail]/All Mail", "\\All", "/"), "all");
    assert.equal(imapFolderKind("Old", "\\Archive"), "archive");
    assert.equal(imapFolderKind("Important", "\\Flagged"), "starred");
  });

  it("maps provider-specific system names without SPECIAL-USE", () => {
    assert.equal(imapFolderKind("INBOX"), "inbox");
    assert.equal(imapFolderKind("inbox"), "inbox");
    assert.equal(imapFolderKind("Sent Items", undefined, "/"), "sent");
    assert.equal(imapFolderKind("INBOX.Sent", undefined, "."), "sent");
    assert.equal(imapFolderKind("[Gmail]/Sent Mail", undefined, "/"), "sent");
    assert.equal(imapFolderKind("Deleted Items", undefined, "/"), "trash");
    assert.equal(imapFolderKind("Junk E-mail", undefined, "/"), "spam");
    assert.equal(imapFolderKind("Bulk Mail", undefined, "/"), "spam");
  });

  it("never classifies custom folders by substring (regression)", () => {
    assert.equal(imapFolderKind("Small Business", undefined, "/"), "custom");
    assert.equal(imapFolderKind("Sent Ideas", undefined, "/"), "custom");
    assert.equal(imapFolderKind("Trash Talk", undefined, "/"), "custom");
    assert.equal(imapFolderKind("Clients/Sent", undefined, "/"), "custom");
    assert.equal(imapFolderKind("Projects/2026/Drafts", undefined, "/"), "custom");
  });
});

describe("validateFolderName", () => {
  it("trims and accepts normal names", () => {
    assert.equal(validateFolderName("  Bookings 2026 "), "Bookings 2026");
  });
  it("rejects empty, oversized, control characters, separators and reserved names", () => {
    for (const bad of [undefined, 1, "", "   ", "x".repeat(121), "a\r\nb", "a\u0000", "a/b", "a\\b", "INBOX", "inbox"]) {
      assert.throws(() => validateFolderName(bad), (e: { status?: number }) => e.status === 400, String(bad));
    }
  });
});

describe("requireMutableFolder", () => {
  const imapFolders = [folder("INBOX", "inbox"), folder("Sent", "sent"), folder("Trash", "trash"), folder("Clients", "custom")];

  it("allows user folders", () => {
    assert.equal(requireMutableFolder("imap", caps(), imapFolders, "Clients").id, "Clients");
  });

  it("refuses system folders on every provider", () => {
    for (const id of ["INBOX", "Sent", "Trash"]) {
      assert.throws(() => requireMutableFolder("imap", caps(), imapFolders, id), (e: { status?: number }) => e.status === 400);
    }
  });

  it("fails closed with 404 for unknown ids (no blind rename/delete)", () => {
    assert.throws(() => requireMutableFolder("imap", caps(), imapFolders, "../../etc"), (e: { status?: number }) => e.status === 404);
  });

  it("refuses when the provider lacks folder and label capabilities", () => {
    assert.throws(() => requireMutableFolder("imap", caps({ customFolders: false, labels: false }), imapFolders, "Clients"), (e: { status?: number }) => e.status === 409);
  });

  it("treats only Gmail user labels (Label_*) as mutable", () => {
    const gmail = [folder("INBOX", "inbox"), folder("CATEGORY_PROMOTIONS", "custom"), folder("IMPORTANT", "custom"), folder("Label_12", "custom", "Bookings")];
    assert.equal(isUserFolder("gmail", gmail[3]), true);
    assert.equal(isUserFolder("gmail", gmail[1]), false);
    assert.throws(() => requireMutableFolder("gmail", caps({ customFolders: false, labels: true }), gmail, "IMPORTANT"), (e: { status?: number }) => e.status === 400);
    assert.equal(requireMutableFolder("gmail", caps({ customFolders: false, labels: true }), gmail, "Label_12").name, "Bookings");
  });

  it("resolves only within the folder list of the authorized account", () => {
    const otherAccountFolders = [folder("Secret", "custom")];
    assert.throws(() => requireMutableFolder("imap", caps(), imapFolders, otherAccountFolders[0].id), (e: { status?: number }) => e.status === 404);
  });
});
