import "server-only";
import { TitanEmailProvider, type MailServerEndpoints } from "./titan-provider";
import type { EmailProviderName } from "./types";
import { validateMailServerEndpoint } from "./network-security";

export interface GenericImapSmtpAccount {
  accountId: string;
  emailAddress: string;
  displayName: string;
  password: string;
  appendSent?: boolean;
  server: MailServerEndpoints;
}

/**
 * Universal standards-compatible IMAP/SMTP provider.
 *
 * Reuses the hardened Titan IMAP/SMTP implementation but supports custom secure
 * hosts/ports/TLS, separate SMTP credentials, and full folder/message operations.
 * Validates destinations with centralized SSRF rules; TLS certificate verification
 * is always on; plaintext authentication is rejected.
 */
export class GenericImapSmtpProvider extends TitanEmailProvider {
  readonly provider: EmailProviderName = "imap";

  constructor(account: GenericImapSmtpAccount) {
    const server = sanitizeServer(account.server);
    super({
      accountId: account.accountId,
      emailAddress: account.emailAddress,
      displayName: account.displayName,
      password: account.password,
      appendSent: account.appendSent ?? true,
      server,
    });
  }
}

function sanitizeServer(server: MailServerEndpoints): MailServerEndpoints {
  // Throws on unsafe hosts, plaintext, IMAP STARTTLS, or any port/TLS pairing other than 993/TLS, 465/TLS, 587/STARTTLS.
  validateMailServerEndpoint({ host: server.imapHost, port: server.imapPort, tlsMode: server.imapTlsMode ?? "tls", kind: "imap" });
  const smtp = validateMailServerEndpoint({ host: server.smtpHost, port: server.smtpPort, tlsMode: server.smtpTlsMode ?? "tls", kind: "smtp" });
  // Never permit disabling certificate validation or plaintext authentication.
  return { ...server, imapTlsMode: "tls", smtpTlsMode: smtp.tlsMode };
}
