import "server-only";
import { decryptSecret } from "./crypto";
import { getGmailRefreshToken, getTitanPassword, type EmailAccountDocument } from "./accounts";
import { GmailEmailProvider } from "./gmail-provider";
import { GenericImapSmtpProvider } from "./imap-smtp-provider";
import type { MailServerEndpoints } from "./titan-provider";
import type { EmailProvider } from "./types";
import { EmailModuleError } from "./auth";
import { TitanEmailProvider } from "./titan-provider";
import { MicrosoftGraphProvider } from "./microsoft-graph-provider";
import { getMicrosoftAccessToken, markMicrosoftReauthRequired } from "./microsoft-oauth";
import { assertAuthorizedAccount, type AuthorizedAccount } from "./account-access";

/**
 * Builds a provider ONLY from an AuthorizedAccount issued by account-access.ts.
 * There is no unauthenticated overload: every caller must authorize first.
 */
export async function createProviderForAccount(access: AuthorizedAccount): Promise<EmailProvider> {
  const { account } = assertAuthorizedAccount(access);
  if (account.provider === "titan") {
    const password = await getTitanPassword(account);
    return new TitanEmailProvider({ accountId: account._id, emailAddress: account.emailAddress, displayName: account.displayName, password, appendSent: account.appendSent === true });
  }
  if (account.provider === "gmail") {
    const refreshToken = await getGmailRefreshToken(account);
    return new GmailEmailProvider({ accountId: account._id, emailAddress: account.emailAddress, displayName: account.displayName, refreshToken });
  }
  if (account.provider === "microsoft") {
    // Microsoft retired basic auth for IMAP/SMTP: Graph + OAuth only. Never fall back to password IMAP.
    if (account.authMethod && account.authMethod !== "oauth2-microsoft") {
      throw new EmailModuleError(409, "This Microsoft account must be reconnected with Microsoft sign-in", "RECONFIGURE_REQUIRED");
    }
    return new MicrosoftGraphProvider({
      accountId: account._id,
      emailAddress: account.emailAddress,
      displayName: account.displayName,
      getAccessToken: () => getMicrosoftAccessToken(account),
      onUnauthorized: () => markMicrosoftReauthRequired(account._id),
    });
  }
  // Universal standards-compatible IMAP/SMTP.
  const password = await getGenericPassword(account);
  return new GenericImapSmtpProvider({
    accountId: account._id,
    emailAddress: account.emailAddress,
    displayName: account.displayName,
    password,
    appendSent: account.appendSent ?? account.accountPreferences?.appendSent ?? true,
    server: genericServer(account, password),
  });
}

async function getGenericPassword(account: EmailAccountDocument): Promise<string> {
  if (!account.credentialsEncrypted) throw new Error("Email account is not connected");
  const parsed = JSON.parse(decryptSecret(account.credentialsEncrypted)) as { password?: string; appPassword?: string; accessToken?: string; token?: string };
  const password = parsed.password ?? parsed.appPassword ?? parsed.accessToken ?? parsed.token;
  if (!password) throw new Error("Email account is not connected");
  return password;
}

function getSmtpPassword(account: EmailAccountDocument, fallback: string): string {
  const enc = account.smtpServer?.credentialsEncrypted;
  if (enc) {
    try {
      const parsed = JSON.parse(decryptSecret(enc)) as { password?: string; appPassword?: string };
      return parsed.password ?? parsed.appPassword ?? fallback;
    } catch {
      return fallback;
    }
  }
  return fallback;
}

function genericServer(account: EmailAccountDocument, incomingPassword: string): MailServerEndpoints {
  const imap = account.imapServer;
  const smtp = account.smtpServer;
  // Legacy records saved with IMAP STARTTLS/143 or invalid SMTP pairings must be reconfigured, never downgraded.
  if (imap && (String(imap.tlsMode) !== "tls" || imap.port !== 993)) {
    throw new EmailModuleError(409, "This account must be reconfigured: IMAP requires port 993 with TLS", "RECONFIGURE_REQUIRED");
  }
  if (smtp && !((smtp.port === 465 && smtp.tlsMode === "tls") || (smtp.port === 587 && smtp.tlsMode === "starttls"))) {
    throw new EmailModuleError(409, "This account must be reconfigured: SMTP requires 465/TLS or 587/STARTTLS", "RECONFIGURE_REQUIRED");
  }
  const domain = account.emailAddress.split("@")[1] ?? "";
  const imapHost = imap?.host ?? `imap.${domain}`;
  const smtpHost = smtp?.host ?? `mail.${domain}`;
  // We need the decrypted incoming password to optionally reuse for SMTP; re-read safely.
  return {
    imapHost,
    imapPort: imap?.port ?? 993,
    imapTlsMode: "tls",
    smtpHost,
    smtpPort: smtp?.port ?? 465,
    smtpTlsMode: smtp?.tlsMode ?? "tls",
    ...(imap?.username ? { imapUsername: imap.username } : {}),
    ...(smtp?.username ? { smtpUsername: smtp.username } : {}),
    ...(smtp?.useSeparateCredentials ? { useSeparateSmtpCredentials: true, smtpPassword: getSmtpPassword(account, incomingPassword) } : {}),
  };
}

export { getSmtpPassword };
