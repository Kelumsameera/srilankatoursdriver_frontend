import type { EmailProviderCapabilities, EmailProviderName } from "./types";

/** Supported authentication methods. OAuth requires one-time server app registration; never bypasses MFA/app-password rules. */
export type EmailAuthMethod =
  | "password"
  | "app-password"
  | "oauth2-google"
  | "oauth2-microsoft";

export interface ProviderServerDefaults {
  imapHost?: string;
  imapPort?: number;
  /** IMAP is always implicit TLS on 993. */
  imapTls?: "tls";
  smtpHost?: string;
  smtpPort?: number;
  smtpTls?: "tls" | "starttls";
  /** Username convention, e.g. full email address. */
  usernameHint?: string;
}

export interface EmailProviderDescriptor {
  /** Universal provider key persisted on accounts. */
  provider: EmailProviderName;
  /** Stable registry id. */
  id: string;
  label: string;
  /** Known email domains for safe automatic provider identification. */
  domains: string[];
  /** Substrings that may appear in MX hostnames (hints only; never determines IMAP/SMTP endpoints). */
  mxHints: string[];
  authMethods: EmailAuthMethod[];
  /** True when password-style authentication is not accepted at all. */
  oauthOnly: boolean;
  /** True when app-password is required for mail protocols. */
  appPasswordRequired: boolean;
  serverDefaults: ProviderServerDefaults;
  /** Link to official provider help for app passwords / OAuth. */
  helpUrl?: string;
  /** Provider security notes. */
  notes: string;
  /** Capability matrix used for UI + operation gating. */
  capabilities: EmailProviderCapabilities;
  /** Whether manual IMAP/SMTP fallback should be offered. */
  manualFallback: boolean;
}

const GMAIL_CAPABILITIES: EmailProviderCapabilities = {
  receiving: true, sending: true, reply: true, forward: true, drafts: true, customFolders: false, labels: true,
  starred: true, archive: true, spam: true, trashRestore: true, attachments: true, threading: true, search: true, sentSync: "provider",
};

const MICROSOFT_CAPABILITIES: EmailProviderCapabilities = {
  receiving: true, sending: true, reply: true, forward: true, drafts: true, customFolders: true, labels: false,
  starred: true, archive: true, spam: true, trashRestore: true, attachments: true, threading: true, search: true, sentSync: "provider",
};

const GENERIC_IMAP_CAPABILITIES: EmailProviderCapabilities = {
  receiving: true, sending: true, reply: true, forward: true, drafts: true, customFolders: true, labels: false,
  starred: true, archive: true, spam: true, trashRestore: true, attachments: true, threading: true, search: true, sentSync: "append",
};

export const EMAIL_PROVIDER_REGISTRY: readonly EmailProviderDescriptor[] = [
  {
    provider: "gmail", id: "gmail", label: "Gmail", domains: ["gmail.com", "googlemail.com"], mxHints: ["google.com", "googlemail.com"],
    authMethods: ["oauth2-google"], oauthOnly: true, appPasswordRequired: false, serverDefaults: { usernameHint: "full email address" },
    helpUrl: "https://support.google.com/accounts/answer/185833", notes: "Gmail requires Google OAuth. App passwords are not supported for Gmail in this app.", capabilities: GMAIL_CAPABILITIES, manualFallback: false,
  },
  {
    provider: "gmail", id: "google-workspace", label: "Google Workspace", domains: [], mxHints: ["google.com", "googlemail.com"],
    authMethods: ["oauth2-google"], oauthOnly: true, appPasswordRequired: false, serverDefaults: { usernameHint: "full email address" },
    helpUrl: "https://support.google.com/a/answer/41964", notes: "Google Workspace requires Google OAuth with an admin-registered OAuth app.", capabilities: GMAIL_CAPABILITIES, manualFallback: false,
  },
  {
    provider: "microsoft", id: "outlook", label: "Outlook.com / Hotmail / Live", domains: ["outlook.com", "hotmail.com", "live.com", "msn.com", "passport.com"], mxHints: ["olc.protection.outlook.com", "hotmail.com"],
    authMethods: ["oauth2-microsoft"], oauthOnly: true, appPasswordRequired: false, serverDefaults: { usernameHint: "full email address" },
    helpUrl: "https://support.microsoft.com/office/modern-authentication-methods-now-needed-to-continue-syncing-outlook-email-in-non-microsoft-email-apps-c5d65390-9676-4763-b41f-d7986499a90d",
    notes: "Outlook.com requires Microsoft sign-in (OAuth). Passwords and app passwords are no longer accepted for third-party mail access. Connected through Microsoft Graph.", capabilities: MICROSOFT_CAPABILITIES, manualFallback: false,
  },
  {
    provider: "microsoft", id: "microsoft-365", label: "Microsoft 365", domains: [], mxHints: ["mail.protection.outlook.com"],
    authMethods: ["oauth2-microsoft"], oauthOnly: true, appPasswordRequired: false, serverDefaults: { usernameHint: "full email address" },
    helpUrl: "https://learn.microsoft.com/exchange/clients-and-mobile-in-exchange-online/deprecation-of-basic-authentication-exchange-online",
    notes: "Exchange Online has retired basic authentication. Requires Microsoft sign-in; the tenant admin may need to grant consent. Connected through Microsoft Graph.", capabilities: MICROSOFT_CAPABILITIES, manualFallback: false,
  },
  {
    provider: "imap", id: "yahoo", label: "Yahoo Mail", domains: ["yahoo.com", "ymail.com", "rocketmail.com"], mxHints: ["yahoodns.net", "yahoo.com"],
    authMethods: ["app-password"], oauthOnly: false, appPasswordRequired: true,
    serverDefaults: { imapHost: "imap.mail.yahoo.com", imapPort: 993, imapTls: "tls", smtpHost: "smtp.mail.yahoo.com", smtpPort: 465, smtpTls: "tls", usernameHint: "full email address" },
    helpUrl: "https://help.yahoo.com/kb/SLN15241.html", notes: "Yahoo requires an app password (Account security → Generate app password) for IMAP/SMTP.", capabilities: GENERIC_IMAP_CAPABILITIES, manualFallback: true,
  },
  {
    provider: "imap", id: "zoho", label: "Zoho Mail", domains: ["zoho.com", "zohomail.com"], mxHints: ["zoho.com", "zohomail.com"],
    authMethods: ["password", "app-password"], oauthOnly: false, appPasswordRequired: false,
    serverDefaults: { imapHost: "imap.zoho.com", imapPort: 993, imapTls: "tls", smtpHost: "smtp.zoho.com", smtpPort: 465, smtpTls: "tls", usernameHint: "full email address" },
    helpUrl: "https://www.zoho.com/mail/help/", notes: "IMAP access must be enabled in Zoho Mail settings. Use an app-specific password when two-factor authentication is on. Accounts in other data centres (e.g. zoho.eu, zoho.in) use region hosts such as imap.zoho.eu — edit Advanced settings.", capabilities: GENERIC_IMAP_CAPABILITIES, manualFallback: true,
  },
  {
    provider: "imap", id: "icloud", label: "iCloud Mail", domains: ["icloud.com", "me.com", "mac.com"], mxHints: ["icloud.com", "apple.com"],
    authMethods: ["app-password"], oauthOnly: false, appPasswordRequired: true,
    serverDefaults: { imapHost: "imap.mail.me.com", imapPort: 993, imapTls: "tls", smtpHost: "smtp.mail.me.com", smtpPort: 587, smtpTls: "starttls", usernameHint: "Apple ID / email" },
    helpUrl: "https://support.apple.com/102525", notes: "iCloud Mail requires an app-specific password (account.apple.com → Sign-In and Security). SMTP uses STARTTLS on 587.", capabilities: GENERIC_IMAP_CAPABILITIES, manualFallback: true,
  },
  {
    provider: "titan", id: "titan", label: "Titan Email", domains: [], mxHints: ["titan.email", "titanmail"],
    authMethods: ["password", "app-password"], oauthOnly: false, appPasswordRequired: false,
    serverDefaults: { imapHost: "imap.titan.email", imapPort: 993, imapTls: "tls", smtpHost: "smtp.titan.email", smtpPort: 465, smtpTls: "tls", usernameHint: "full email address" },
    helpUrl: "https://support.titan.email/", notes: "Titan compatibility preserved. Uses secure TLS IMAP/SMTP.", capabilities: GENERIC_IMAP_CAPABILITIES, manualFallback: true,
  },
  {
    provider: "imap", id: "cpanel-webmail", label: "cPanel Webmail", domains: [], mxHints: [],
    authMethods: ["password", "app-password"], oauthOnly: false, appPasswordRequired: false, serverDefaults: { usernameHint: "full email address" },
    notes: "cPanel Webmail requires manual IMAP/SMTP hostnames (often imap.<domain> / mail.<domain>).", capabilities: GENERIC_IMAP_CAPABILITIES, manualFallback: true,
  },
  {
    provider: "imap", id: "roundcube", label: "Roundcube-compatible", domains: [], mxHints: [],
    authMethods: ["password", "app-password"], oauthOnly: false, appPasswordRequired: false, serverDefaults: { usernameHint: "full email address" },
    notes: "Roundcube webmail front-end; mailbox access uses the underlying IMAP/SMTP servers.", capabilities: GENERIC_IMAP_CAPABILITIES, manualFallback: true,
  },
  {
    provider: "imap", id: "private-business", label: "Private business email", domains: [], mxHints: [],
    authMethods: ["password", "app-password"], oauthOnly: false, appPasswordRequired: false, serverDefaults: { usernameHint: "full email address or domain username" },
    notes: "Custom business mail server. Requires secure TLS IMAP/SMTP and public hostnames.", capabilities: GENERIC_IMAP_CAPABILITIES, manualFallback: true,
  },
  {
    provider: "imap", id: "custom-imap-smtp", label: "Custom IMAP/SMTP", domains: [], mxHints: [],
    authMethods: ["password", "app-password"], oauthOnly: false, appPasswordRequired: false, serverDefaults: { usernameHint: "full email address" },
    notes: "Standards-compatible secure IMAP/SMTP. Manual configuration.", capabilities: GENERIC_IMAP_CAPABILITIES, manualFallback: true,
  },
];

export function getProviderDescriptor(idOrProvider: string): EmailProviderDescriptor | undefined {
  return EMAIL_PROVIDER_REGISTRY.find((d) => d.id === idOrProvider || d.provider === idOrProvider);
}

/** Remove any fixed account-count / provider limitation. */
export function supportedProviders(): readonly EmailProviderDescriptor[] {
  return EMAIL_PROVIDER_REGISTRY;
}
