import "server-only";
import { EmailModuleError } from "./auth";
import { validateMailServerEndpoint } from "./network-security";
import { GenericImapSmtpProvider } from "./imap-smtp-provider";
import { normalizeEmailAddress, safeHeaderValue } from "./sanitize";
import type { MailServerEndpoints } from "./titan-provider";

/** Untrusted manual/auto-detected IMAP/SMTP configuration from the Add Account form. */
export interface ManualAccountConfigInput {
  emailAddress?: unknown;
  displayName?: unknown;
  password?: unknown;
  imapServer?: { host?: unknown; port?: unknown; username?: unknown };
  smtpServer?: { host?: unknown; port?: unknown; tlsMode?: unknown; username?: unknown; useSeparateCredentials?: unknown; password?: unknown };
}

export interface ValidatedAccountConfig {
  emailAddress: string;
  displayName: string;
  password: string;
  server: MailServerEndpoints;
  imapUsername: string;
  smtpUsername: string;
  useSeparateSmtpCredentials: boolean;
  smtpPassword?: string;
}

function str(value: unknown, max = 512): string {
  return typeof value === "string" ? value.slice(0, max) : "";
}

function port(value: unknown, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isInteger(n) ? n : fallback;
}

/**
 * Validate a full manual configuration: email, credentials, public hosts (SSRF), and the only
 * permitted TLS pairings (IMAP 993/TLS; SMTP 465/TLS or 587/STARTTLS). Throws 400 on anything else.
 */
export function validateAccountConfig(input: ManualAccountConfigInput, options: { requirePassword?: boolean } = {}): ValidatedAccountConfig {
  try {
    const emailAddress = normalizeEmailAddress(str(input.emailAddress, 254));
    const password = str(input.password, 1024);
    if (options.requirePassword !== false && !password) throw new Error("Mailbox password or app password is required");
    const imap = validateMailServerEndpoint({ host: str(input.imapServer?.host, 253), port: port(input.imapServer?.port, 993), tlsMode: "tls", kind: "imap" });
    const smtpPort = port(input.smtpServer?.port, 465);
    const smtpTls = str(input.smtpServer?.tlsMode, 16) || (smtpPort === 587 ? "starttls" : "tls");
    const smtp = validateMailServerEndpoint({ host: str(input.smtpServer?.host, 253), port: smtpPort, tlsMode: smtpTls, kind: "smtp" });
    const imapUsername = safeHeaderValue(str(input.imapServer?.username, 254) || emailAddress, 254);
    const smtpUsername = safeHeaderValue(str(input.smtpServer?.username, 254) || imapUsername, 254);
    const useSeparateSmtpCredentials = input.smtpServer?.useSeparateCredentials === true;
    const smtpPassword = useSeparateSmtpCredentials ? str(input.smtpServer?.password, 1024) : undefined;
    if (useSeparateSmtpCredentials && options.requirePassword !== false && !smtpPassword) throw new Error("Outgoing (SMTP) password is required when using separate SMTP credentials");
    return {
      emailAddress,
      displayName: safeHeaderValue(str(input.displayName, 120) || emailAddress, 120),
      password,
      imapUsername,
      smtpUsername,
      useSeparateSmtpCredentials,
      ...(smtpPassword ? { smtpPassword } : {}),
      server: {
        imapHost: imap.host,
        imapPort: imap.port,
        imapTlsMode: "tls",
        imapUsername,
        smtpHost: smtp.host,
        smtpPort: smtp.port,
        smtpTlsMode: smtp.tlsMode,
        smtpUsername,
        ...(useSeparateSmtpCredentials ? { useSeparateSmtpCredentials: true, ...(smtpPassword ? { smtpPassword } : {}) } : {}),
      },
    };
  } catch (error) {
    if (error instanceof EmailModuleError) throw error;
    throw new EmailModuleError(400, error instanceof Error ? error.message : "Invalid account configuration", "INVALID_CONFIG");
  }
}

/** Test incoming + outgoing connections for an unsaved configuration. Nothing is persisted. */
export async function testAccountConfig(config: ValidatedAccountConfig): Promise<{ ok: boolean; message: string }> {
  const provider = new GenericImapSmtpProvider({ accountId: "unsaved", emailAddress: config.emailAddress, displayName: config.displayName, password: config.password, server: config.server });
  try {
    return await provider.testConnection();
  } finally {
    await provider.close();
  }
}
