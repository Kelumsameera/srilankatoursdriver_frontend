import { EmailModuleError } from "./auth";
import type { EmailFolder, EmailFolderKind, EmailProviderCapabilities, EmailProviderName } from "./types";

/** RFC 6154 SPECIAL-USE attributes are authoritative when the server advertises them. */
const SPECIAL_USE: Record<string, EmailFolderKind> = {
  "\\sent": "sent",
  "\\drafts": "drafts",
  "\\junk": "spam",
  "\\trash": "trash",
  "\\archive": "archive",
  "\\flagged": "starred",
  "\\all": "all",
  "\\inbox": "inbox",
};

/** Exact (case-insensitive) leaf names used by servers that lack SPECIAL-USE. Never substring matches. */
const NAME_FALLBACK: Record<string, EmailFolderKind> = {
  inbox: "inbox",
  sent: "sent",
  "sent items": "sent",
  "sent mail": "sent",
  "sent messages": "sent",
  drafts: "drafts",
  draft: "drafts",
  junk: "spam",
  "junk e-mail": "spam",
  "junk email": "spam",
  spam: "spam",
  "bulk mail": "spam",
  trash: "trash",
  "deleted items": "trash",
  "deleted messages": "trash",
  bin: "trash",
  archive: "archive",
  archives: "archive",
  starred: "starred",
  flagged: "starred",
  "all mail": "all",
};

/** Maps an IMAP mailbox to a folder kind: SPECIAL-USE first, then an exact leaf-name match, else custom. */
export function imapFolderKind(path: string, specialUse?: string, delimiter?: string): EmailFolderKind {
  if (path.toUpperCase() === "INBOX") return "inbox";
  const flag = specialUse?.trim().toLowerCase();
  if (flag && SPECIAL_USE[flag]) return SPECIAL_USE[flag];
  const parts = delimiter ? path.split(delimiter) : path.split(/[/.]/);
  const leaf = (parts[parts.length - 1] ?? path).trim().toLowerCase();
  // Only top-level or provider-prefixed ("[Gmail]/Sent Mail", "INBOX.Sent") system names count.
  if (parts.length > 2) return "custom";
  if (parts.length === 2 && !/^(\[gmail\]|\[google mail\]|inbox)$/i.test(parts[0].trim())) return "custom";
  return NAME_FALLBACK[leaf] ?? "custom";
}

/** Validates a user-supplied folder / label name. Returns the trimmed name. */
export function validateFolderName(name: unknown): string {
  if (typeof name !== "string") throw new EmailModuleError(400, "Folder name is required", "INVALID_FOLDER");
  const trimmed = name.trim();
  if (!trimmed) throw new EmailModuleError(400, "Folder name is required", "INVALID_FOLDER");
  if (trimmed.length > 120) throw new EmailModuleError(400, "Folder name is too long", "INVALID_FOLDER");
  // Reject control characters (CR/LF/NUL: command/header injection) and hierarchy separators.
  for (const ch of trimmed) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) throw new EmailModuleError(400, "Folder name contains invalid characters", "INVALID_FOLDER");
  }
  if (/[\\/]/.test(trimmed)) throw new EmailModuleError(400, "Folder name cannot contain / or \\", "INVALID_FOLDER");
  if (/^inbox$/i.test(trimmed)) throw new EmailModuleError(400, "This folder name is reserved", "INVALID_FOLDER");
  return trimmed;
}

export function assertFolderManagementSupported(capabilities: EmailProviderCapabilities): void {
  if (!capabilities.customFolders && !capabilities.labels) throw new EmailModuleError(409, "This provider does not support custom folders", "UNSUPPORTED");
}

/** True when the folder belongs to the user (renamable/deletable) rather than the provider. */
export function isUserFolder(provider: EmailProviderName, folder: EmailFolder): boolean {
  if (folder.kind !== "custom") return false;
  if (provider === "gmail") return folder.id.startsWith("Label_");
  return true;
}

/** Resolves a folder for rename/delete, failing closed on unknown ids and provider/system folders. */
export function requireMutableFolder(provider: EmailProviderName, capabilities: EmailProviderCapabilities, folders: EmailFolder[], id: string): EmailFolder {
  assertFolderManagementSupported(capabilities);
  const folder = folders.find((f) => f.id === id || f.path === id);
  if (!folder) throw new EmailModuleError(404, "Folder not found", "NOT_FOUND");
  if (!isUserFolder(provider, folder)) throw new EmailModuleError(400, "System folders cannot be renamed or deleted", "INVALID_FOLDER");
  return folder;
}
