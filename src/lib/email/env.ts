import "server-only";

export const PRODUCTION_DOMAIN = "www.srilankabesttourdriverandguide.com";
export const PRODUCTION_ORIGIN = `https://${PRODUCTION_DOMAIN}`;
export const DEFAULT_GOOGLE_REDIRECT_URI = `${PRODUCTION_ORIGIN}/api/admin/email/oauth/google/callback`;

export const TITAN_EMAIL = (process.env.TITAN_EMAIL || "info@srilankatoursdriver.com").toLowerCase();
export const GMAIL_EMAIL = (process.env.GMAIL_EMAIL || "srilankatoursdriver@gmail.com").toLowerCase();

const TITAN_DEFAULT_IMAP_HOST = "imap.titan.email";
const TITAN_DEFAULT_SMTP_HOST = "smtp.titan.email";

function parsePort(value: string | undefined, fallback: number, name: string): number {
  const port = Number(value || fallback);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`${name} must be a valid TCP port`);
  return port;
}

function titanHost(value: string | undefined, fallback: string) {
  const host = (value || fallback).trim().toLowerCase();
  if (!(host === "titan.email" || host.endsWith(".titan.email"))) {
    throw new Error("Titan mail server host is not an approved Titan endpoint");
  }
  return host;
}

export function titanConfig() {
  const imapHost = titanHost(process.env.TITAN_IMAP_HOST, TITAN_DEFAULT_IMAP_HOST);
  const smtpHost = titanHost(process.env.TITAN_SMTP_HOST, TITAN_DEFAULT_SMTP_HOST);
  return {
    email: TITAN_EMAIL,
    imapHost,
    imapPort: parsePort(process.env.TITAN_IMAP_PORT, 993, "TITAN_IMAP_PORT"),
    smtpHost,
    smtpPort: parsePort(process.env.TITAN_SMTP_PORT, 465, "TITAN_SMTP_PORT"),
    // Keep TLS certificate verification enabled; there is no insecure escape hatch.
    secure: true,
  };
}

export function googleOAuthConfig() {
  return {
    clientId: process.env.GOOGLE_CLIENT_ID || "",
    clientSecret: process.env.GOOGLE_CLIENT_SECRET || "",
    redirectUri: process.env.GOOGLE_REDIRECT_URI || "",
    gmailEmail: GMAIL_EMAIL,
  };
}

export function emailModuleEnabled() {
  return process.env.EMAIL_MODULE_ENABLED !== "false";
}

export function aiEmailEnabled() {
  return process.env.EMAIL_AI_ENABLED === "true" && Boolean(process.env.GEMINI_API_KEY) && process.env.EMAIL_AI_DATA_COMPLIANCE_CONFIRMED === "true";
}

export interface EmailEnvironmentReport {
  ok: boolean;
  errors: string[];
  warnings: string[];
}

/** Server-only configuration check. Never returns secret values. */
export function validateEmailEnvironment(options: { requireGoogle?: boolean; requireMongo?: boolean; requireEncryption?: boolean; production?: boolean } = {}): EmailEnvironmentReport {
  const errors: string[] = [];
  const warnings: string[] = [];
  const env = process.env;

  if (options.requireMongo !== false && !(env.EMAIL_MONGODB_URI || env.MONGODB_URI || env.MONGO_URL)) errors.push("MONGODB_URI or EMAIL_MONGODB_URI is required");
  if (options.requireEncryption !== false) {
    const key = env.EMAIL_ENCRYPTION_KEY;
    if (!key) errors.push("EMAIL_ENCRYPTION_KEY is required");
    else if (key.length < 32) errors.push("EMAIL_ENCRYPTION_KEY must be at least 32 characters or 32-byte key material");
  }
  if (env.EMAIL_MODULE_ENABLED !== undefined && env.EMAIL_MODULE_ENABLED !== "true" && env.EMAIL_MODULE_ENABLED !== "false") errors.push("EMAIL_MODULE_ENABLED must be true or false");

  // No sensitive email setting may ever be exposed to browser bundles.
  for (const name of Object.keys(env)) {
    if (name.startsWith("NEXT_PUBLIC_") && /EMAIL|TITAN|GMAIL|GOOGLE_CLIENT|MICROSOFT_CLIENT|SMTP|IMAP|MONGODB|GEMINI|SMTP_PASSWORD|CRON_SECRET/.test(name)) errors.push(`${name} must not use NEXT_PUBLIC_`);
  }

  if (env.TITAN_EMAIL && env.TITAN_EMAIL.toLowerCase() !== TITAN_EMAIL) errors.push("TITAN_EMAIL is inconsistent");
  if (env.GMAIL_EMAIL && env.GMAIL_EMAIL.toLowerCase() !== GMAIL_EMAIL) errors.push("GMAIL_EMAIL is inconsistent");
  if (env.GMAIL_EMAIL && env.GMAIL_EMAIL.toLowerCase() !== "srilankatoursdriver@gmail.com") errors.push("Only srilankatoursdriver@gmail.com is allowed for Gmail");

  try { titanConfig(); } catch (error) { errors.push(error instanceof Error ? error.message : "Invalid Titan configuration"); }

  const requireGoogle = options.requireGoogle === true;
  if (requireGoogle || env.GOOGLE_CLIENT_ID || env.GOOGLE_CLIENT_SECRET || env.GOOGLE_REDIRECT_URI) {
    if (!env.GOOGLE_CLIENT_ID) errors.push("GOOGLE_CLIENT_ID is required for Gmail OAuth");
    if (!env.GOOGLE_CLIENT_SECRET) errors.push("GOOGLE_CLIENT_SECRET is required for Gmail OAuth");
    const redirect = env.GOOGLE_REDIRECT_URI || (requireGoogle ? DEFAULT_GOOGLE_REDIRECT_URI : "");
    if (!redirect) errors.push("GOOGLE_REDIRECT_URI is required for Gmail OAuth");
    else if (!isValidGoogleRedirectUri(redirect, options.production === true)) errors.push("GOOGLE_REDIRECT_URI is invalid or does not match the exact callback");
    if (requireGoogle && !env.GOOGLE_CLIENT_ID?.startsWith("https://") && !/^[0-9]+-[a-zA-Z0-9_-]+\.apps\.googleusercontent\.com$/.test(env.GOOGLE_CLIENT_ID ?? "")) warnings.push("GOOGLE_CLIENT_ID format could not be verified");
  }

  if (env.EMAIL_AI_ENABLED === "true" && env.EMAIL_AI_DATA_COMPLIANCE_CONFIRMED !== "true") errors.push("EMAIL_AI_DATA_COMPLIANCE_CONFIRMED=true is required when EMAIL_AI_ENABLED=true");
  if (env.EMAIL_AI_ENABLED === "true" && !env.GEMINI_API_KEY) errors.push("GEMINI_API_KEY is required when EMAIL_AI_ENABLED=true");
  if (env.EMAIL_AI_ENABLED !== undefined && env.EMAIL_AI_ENABLED !== "true" && env.EMAIL_AI_ENABLED !== "false") errors.push("EMAIL_AI_ENABLED must be true or false");

  for (const name of ["EMAIL_MAX_ATTACHMENT_FILES", "EMAIL_MAX_ATTACHMENT_BYTES", "EMAIL_MAX_ATTACHMENT_TOTAL_BYTES", "EMAIL_MAX_REQUEST_BYTES", "EMAIL_MAX_ATTACHMENT_DOWNLOAD_BYTES"]) {
    const raw = env[name];
    if (raw && (!/^\d+$/.test(raw) || Number(raw) <= 0)) errors.push(`${name} must be a positive integer`);
  }

  return { ok: errors.length === 0, errors, warnings };
}

function isValidGoogleRedirectUri(uri: string, production: boolean): boolean {
  try {
    const url = new URL(uri);
    if (url.pathname !== "/api/admin/email/oauth/google/callback") return false;
    if (production) return url.protocol === "https:" && url.host === PRODUCTION_DOMAIN && url.toString().replace(/\/$/, "") === DEFAULT_GOOGLE_REDIRECT_URI;
    return url.protocol === "https:" || (url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1"));
  } catch {
    return false;
  }
}
