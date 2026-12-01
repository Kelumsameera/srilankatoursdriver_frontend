import "server-only";
import { buildRawMime } from "./mime";
import { safeAttachmentFilename, safeContentType, safeHeaderValue, sanitizeEmailHtml } from "./sanitize";
import { EmailModuleError } from "./auth";
import type { EmailAddress, EmailAttachment, EmailAttachmentMeta, EmailFolder, EmailFolderKind, EmailListResult, EmailMessage, EmailProvider, EmailProviderCapabilities, SendEmailInput, SendEmailResult } from "./types";

/**
 * Microsoft Graph mail provider (Outlook.com, Hotmail, Live, Microsoft 365).
 * Talks only to the fixed host graph.microsoft.com over HTTPS (no user-controlled destinations).
 * Access tokens come from an injected getter so refresh/rotation stays in microsoft-oauth.ts.
 */

export const GRAPH_BASE = "https://graph.microsoft.com/v1.0";
/** Graph sendMail with MIME has a ~4 MB request ceiling. */
const MAX_MIME_BYTES = 3_500_000;
const MAX_PAGE = 100;

const WELL_KNOWN: Record<string, EmailFolderKind> = {
  inbox: "inbox",
  sentitems: "sent",
  drafts: "drafts",
  archive: "archive",
  junkemail: "spam",
  deleteditems: "trash",
};

/** Map app-level folder names to Graph well-known folder names. */
const FOLDER_ALIASES: Record<string, string> = {
  INBOX: "inbox",
  SENT: "sentitems",
  DRAFTS: "drafts",
  ARCHIVE: "archive",
  SPAM: "junkemail",
  JUNK: "junkemail",
  TRASH: "deleteditems",
};

export interface MicrosoftGraphAccount {
  accountId: string;
  emailAddress: string;
  displayName: string;
  getAccessToken: () => Promise<string>;
  /** Called when Graph rejects the token so the account can be flagged for reauthentication. */
  onUnauthorized?: () => Promise<void>;
  fetchImpl?: typeof fetch;
}

interface GraphRecipient {
  emailAddress?: { name?: string; address?: string };
}

interface GraphMessage {
  id: string;
  subject?: string;
  from?: GraphRecipient;
  toRecipients?: GraphRecipient[];
  ccRecipients?: GraphRecipient[];
  bccRecipients?: GraphRecipient[];
  receivedDateTime?: string;
  bodyPreview?: string;
  body?: { contentType?: string; content?: string };
  isRead?: boolean;
  flag?: { flagStatus?: string };
  hasAttachments?: boolean;
  conversationId?: string;
  internetMessageId?: string;
  parentFolderId?: string;
  internetMessageHeaders?: { name: string; value: string }[];
}

interface GraphAttachment {
  "@odata.type"?: string;
  id: string;
  name?: string;
  contentType?: string;
  size?: number;
  isInline?: boolean;
  contentId?: string;
  contentBytes?: string;
}

const LIST_SELECT = "id,subject,from,toRecipients,ccRecipients,receivedDateTime,bodyPreview,isRead,flag,hasAttachments,conversationId,internetMessageId";

export function graphFolderSegment(folder: string): string {
  const alias = FOLDER_ALIASES[folder.toUpperCase()];
  if (alias) return alias;
  if (Object.prototype.hasOwnProperty.call(WELL_KNOWN, folder.toLowerCase())) return folder.toLowerCase();
  if (!/^[A-Za-z0-9=_\-+/]{1,512}$/.test(folder)) throw new EmailModuleError(400, "Invalid folder id", "INVALID_FOLDER");
  return encodeURIComponent(folder);
}

function idSegment(id: string): string {
  if (!/^[A-Za-z0-9=_\-+/]{1,1024}$/.test(id)) throw new EmailModuleError(400, "Invalid message id", "INVALID_ID");
  return encodeURIComponent(id);
}

function toAddress(r: GraphRecipient | undefined): EmailAddress | null {
  const address = r?.emailAddress?.address?.trim().toLowerCase();
  if (!address) return null;
  const name = r?.emailAddress?.name ? safeHeaderValue(r.emailAddress.name, 120) : undefined;
  return { address, ...(name ? { name } : {}) };
}

function toAddresses(list: GraphRecipient[] | undefined): EmailAddress[] {
  return (list ?? []).map(toAddress).filter((a): a is EmailAddress => a !== null);
}

/** OData string literal escaping. */
function odataString(value: string): string {
  return `'${value.replace(/'/g, "''").replace(/[\r\n]/g, " ").slice(0, 200)}'`;
}

export class MicrosoftGraphProvider implements EmailProvider {
  readonly provider = "microsoft" as const;
  readonly capabilities: EmailProviderCapabilities = {
    receiving: true, sending: true, reply: true, forward: true, drafts: true, customFolders: true, labels: false,
    starred: true, archive: true, spam: true, trashRestore: true, attachments: true, threading: true, search: true, sentSync: "provider",
  };

  constructor(private readonly account: MicrosoftGraphAccount) {}

  private async api<T>(path: string, init: { method?: string; body?: unknown; rawBody?: string; contentType?: string; headers?: Record<string, string> } = {}): Promise<T> {
    const token = await this.account.getAccessToken();
    const fetchImpl = this.account.fetchImpl ?? fetch;
    const response = await fetchImpl(`${GRAPH_BASE}${path}`, {
      method: init.method ?? "GET",
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/json",
        ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
        ...(init.rawBody !== undefined ? { "content-type": init.contentType ?? "text/plain" } : {}),
        ...init.headers,
      },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      ...(init.rawBody !== undefined ? { body: init.rawBody } : {}),
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
    if (response.status === 401) {
      await this.account.onUnauthorized?.();
      throw new EmailModuleError(401, "Microsoft account needs to be reconnected", "REAUTH_REQUIRED");
    }
    if (response.status === 404) throw new EmailModuleError(404, "Not found", "NOT_FOUND");
    if (response.status === 429) throw new EmailModuleError(429, "Microsoft rate limit reached; try again shortly", "RATE_LIMITED");
    if (!response.ok) throw new EmailModuleError(502, `Microsoft Graph request failed (${response.status})`, "PROVIDER_ERROR");
    if (response.status === 202 || response.status === 204) return undefined as T;
    return (await response.json()) as T;
  }

  async listFolders(): Promise<EmailFolder[]> {
    const wellKnownIds = new Map<string, EmailFolderKind>();
    await Promise.all(
      Object.entries(WELL_KNOWN).map(async ([name, kind]) => {
        try {
          const folder = await this.api<{ id: string }>(`/me/mailFolders/${name}?$select=id`);
          wellKnownIds.set(folder.id, kind);
        } catch {
          // e.g. some mailboxes have no Archive folder yet
        }
      }),
    );
    const result = await this.api<{ value: { id: string; displayName: string; totalItemCount?: number; unreadItemCount?: number }[] }>(
      `/me/mailFolders?$top=${MAX_PAGE}&$select=id,displayName,totalItemCount,unreadItemCount`,
    );
    return result.value.map((f) => {
      const kind = wellKnownIds.get(f.id) ?? "custom";
      return { id: f.id, name: f.displayName, path: f.id, kind, ...(kind !== "custom" ? { specialUse: kind } : {}), total: f.totalItemCount ?? 0, unread: f.unreadItemCount ?? 0 };
    });
  }

  async listMessages(input: Parameters<EmailProvider["listMessages"]>[0]): Promise<EmailListResult> {
    const offset = Math.max(0, Math.floor(input.offset ?? 0));
    const limit = Math.min(MAX_PAGE, Math.max(1, Math.floor(input.limit ?? 25)));
    const folder = graphFolderSegment(input.folder || "INBOX");
    const params = new URLSearchParams({ $select: LIST_SELECT, $top: String(limit) });
    const headers: Record<string, string> = {};
    if (input.search) {
      // $search cannot be combined with $orderby/$skip; results come back in relevance/date order.
      params.set("$search", `"${input.search.replace(/["\\\r\n]/g, " ").slice(0, 200)}"`);
      headers["ConsistencyLevel"] = "eventual";
    } else {
      const filters: string[] = [];
      if (input.unreadOnly) filters.push("isRead eq false");
      if (input.starredOnly) filters.push("flag/flagStatus eq 'flagged'");
      if (input.hasAttachment) filters.push("hasAttachments eq true");
      if (input.since) filters.push(`receivedDateTime ge ${new Date(input.since).toISOString()}`);
      if (input.before) filters.push(`receivedDateTime lt ${new Date(input.before).toISOString()}`);
      if (input.from) filters.push(`from/emailAddress/address eq ${odataString(input.from.toLowerCase())}`);
      if (input.subject) filters.push(`contains(subject, ${odataString(input.subject)})`);
      if (filters.length) params.set("$filter", filters.join(" and "));
      // Graph requires orderby properties to appear in $filter first when both are used.
      params.set("$orderby", "receivedDateTime desc");
      params.set("$skip", String(offset));
      params.set("$count", "true");
    }
    const result = await this.api<{ value: GraphMessage[]; "@odata.count"?: number; "@odata.nextLink"?: string }>(`/me/mailFolders/${folder}/messages?${params.toString()}`, { headers });
    const items = result.value.map((m) => this.toMessage(m, input.folder || "INBOX", false));
    const total = result["@odata.count"] ?? offset + items.length + (result["@odata.nextLink"] ? 1 : 0);
    const hasMore = Boolean(result["@odata.nextLink"]) && !input.search;
    return { items, total, offset, limit, hasMore, ...(hasMore ? { nextOffset: offset + items.length } : {}) };
  }

  private toMessage(m: GraphMessage, folder: string, full: boolean, attachments: EmailAttachmentMeta[] = []): EmailMessage {
    const isHtml = m.body?.contentType?.toLowerCase() === "html";
    const content = m.body?.content ?? "";
    const headers = new Map((m.internetMessageHeaders ?? []).map((h) => [h.name.toLowerCase(), h.value]));
    const references = (headers.get("references") ?? "").split(/\s+/).filter(Boolean).slice(0, 100);
    const inReplyTo = headers.get("in-reply-to");
    return {
      id: m.id,
      accountId: this.account.accountId,
      provider: "microsoft",
      folder,
      ...(m.internetMessageId ? { messageId: m.internetMessageId } : {}),
      ...(m.conversationId ? { threadId: m.conversationId } : {}),
      subject: safeHeaderValue(m.subject ?? "", 998),
      from: m.from ? toAddresses([m.from]) : [],
      to: toAddresses(m.toRecipients),
      cc: toAddresses(m.ccRecipients),
      ...(m.bccRecipients ? { bcc: toAddresses(m.bccRecipients) } : {}),
      date: m.receivedDateTime ?? new Date(0).toISOString(),
      snippet: (m.bodyPreview ?? "").slice(0, 300),
      html: full && isHtml ? sanitizeEmailHtml(content, { allowCid: true }) : "",
      text: full && !isHtml ? content.slice(0, 1_000_000) : "",
      read: m.isRead === true,
      starred: m.flag?.flagStatus === "flagged",
      hasAttachments: m.hasAttachments === true,
      attachments,
      labels: [],
      ...(inReplyTo ? { inReplyTo } : {}),
      references,
    };
  }

  async getMessage(input: { folder: string; id: string }): Promise<EmailMessage> {
    const id = idSegment(input.id);
    const [message, attachments] = await Promise.all([
      this.api<GraphMessage>(`/me/messages/${id}?$select=${LIST_SELECT},bccRecipients,body,internetMessageHeaders`, { headers: { Prefer: 'outlook.body-content-type="html"' } }),
      this.api<{ value: GraphAttachment[] }>(`/me/messages/${id}/attachments?$select=id,name,contentType,size,isInline`),
    ]);
    const metas: EmailAttachmentMeta[] = attachments.value
      .filter((a) => a["@odata.type"] === undefined || a["@odata.type"] === "#microsoft.graph.fileAttachment")
      .map((a) => ({ id: a.id, providerAttachmentId: a.id, filename: safeAttachmentFilename(a.name ?? "attachment"), contentType: safeContentType(a.contentType ?? "application/octet-stream"), size: a.size ?? 0, inline: a.isInline === true }));
    return this.toMessage(message, input.folder, true, metas);
  }

  async setRead(input: { folder: string; id: string; read: boolean }): Promise<void> {
    await this.api(`/me/messages/${idSegment(input.id)}`, { method: "PATCH", body: { isRead: input.read } });
  }

  async setStarred(input: { folder: string; id: string; starred: boolean }): Promise<void> {
    await this.api(`/me/messages/${idSegment(input.id)}`, { method: "PATCH", body: { flag: { flagStatus: input.starred ? "flagged" : "notFlagged" } } });
  }

  async moveMessage(input: { folder: string; id: string; destination: string }): Promise<void> {
    const destination = FOLDER_ALIASES[input.destination.toUpperCase()] ?? input.destination;
    graphFolderSegment(destination); // validates
    await this.api(`/me/messages/${idSegment(input.id)}/move`, { method: "POST", body: { destinationId: destination } });
  }

  async archiveMessage(input: { folder: string; id: string }): Promise<void> {
    await this.moveMessage({ ...input, destination: "archive" });
  }

  async trashMessage(input: { folder: string; id: string }): Promise<void> {
    await this.moveMessage({ ...input, destination: "deleteditems" });
  }

  async restoreMessage(input: { folder: string; id: string }): Promise<void> {
    await this.moveMessage({ ...input, destination: "inbox" });
  }

  async deleteMessage(input: { folder: string; id: string }): Promise<void> {
    await this.api(`/me/messages/${idSegment(input.id)}/permanentDelete`, { method: "POST" });
  }

  async markSpam(input: { folder: string; id: string; spam: boolean }): Promise<void> {
    await this.moveMessage({ ...input, destination: input.spam ? "junkemail" : "inbox" });
  }

  async createFolder(name: string): Promise<EmailFolder> {
    const displayName = safeHeaderValue(name, 120);
    if (!displayName) throw new EmailModuleError(400, "Folder name is required", "INVALID_FOLDER");
    const created = await this.api<{ id: string; displayName: string }>(`/me/mailFolders`, { method: "POST", body: { displayName } });
    return { id: created.id, name: created.displayName, path: created.id, kind: "custom", total: 0, unread: 0 };
  }

  async renameFolder(input: { id: string; name: string }): Promise<void> {
    const displayName = safeHeaderValue(input.name, 120);
    if (!displayName) throw new EmailModuleError(400, "Folder name is required", "INVALID_FOLDER");
    await this.api(`/me/mailFolders/${graphFolderSegment(input.id)}`, { method: "PATCH", body: { displayName } });
  }

  async deleteFolder(id: string): Promise<void> {
    if (FOLDER_ALIASES[id.toUpperCase()] || WELL_KNOWN[id.toLowerCase()]) throw new EmailModuleError(400, "System folders cannot be deleted", "INVALID_FOLDER");
    await this.api(`/me/mailFolders/${graphFolderSegment(id)}`, { method: "DELETE" });
  }

  async sendMail(input: SendEmailInput): Promise<SendEmailResult> {
    if (input.from.address.toLowerCase() !== this.account.emailAddress.toLowerCase()) throw new EmailModuleError(403, "Sending identity does not match the Microsoft account", "FORBIDDEN");
    const raw = await buildRawMime(input);
    const encoded = raw.toString("base64");
    if (encoded.length > MAX_MIME_BYTES) throw new EmailModuleError(413, "Message is too large for Microsoft Graph sending", "MESSAGE_TOO_LARGE");
    // 202 Accepted = queued by Exchange; not a delivery confirmation. Saved to Sent Items by the provider.
    await this.api(`/me/sendMail`, { method: "POST", rawBody: encoded, contentType: "text/plain" });
    return { providerAccepted: true, ...(input.messageId ? { messageId: input.messageId } : {}), appendedToSent: true, sentSync: "provider" };
  }

  async getAttachment(input: { folder: string; messageId: string; attachmentId: string }): Promise<EmailAttachment> {
    const attachment = await this.api<GraphAttachment>(`/me/messages/${idSegment(input.messageId)}/attachments/${idSegment(input.attachmentId)}`);
    if (attachment["@odata.type"] && attachment["@odata.type"] !== "#microsoft.graph.fileAttachment") throw new EmailModuleError(415, "Only file attachments can be downloaded", "UNSUPPORTED_ATTACHMENT");
    if (!attachment.contentBytes) throw new EmailModuleError(404, "Attachment data not found", "NOT_FOUND");
    const content = Buffer.from(attachment.contentBytes, "base64");
    return {
      id: attachment.id,
      providerAttachmentId: attachment.id,
      filename: safeAttachmentFilename(attachment.name ?? "attachment"),
      contentType: safeContentType(attachment.contentType ?? "application/octet-stream"),
      size: content.length,
      inline: attachment.isInline === true,
      ...(attachment.contentId ? { contentId: attachment.contentId } : {}),
      content,
    };
  }

  async testConnection(): Promise<{ ok: boolean; message: string }> {
    try {
      const me = await this.api<{ mail?: string; userPrincipalName?: string }>(`/me?$select=mail,userPrincipalName`);
      const identity = (me.mail ?? me.userPrincipalName ?? "").toLowerCase();
      if (identity && identity !== this.account.emailAddress.toLowerCase()) return { ok: false, message: "Connected Microsoft identity does not match this account" };
      await this.api(`/me/mailFolders/inbox?$select=id`);
      return { ok: true, message: "Microsoft Graph mailbox access succeeded" };
    } catch (error) {
      if (error instanceof EmailModuleError && error.code === "REAUTH_REQUIRED") return { ok: false, message: "Microsoft account needs to be reconnected" };
      return { ok: false, message: "Microsoft connection failed; check consent, permissions and tenant policy" };
    }
  }

  async close(): Promise<void> {}
}
