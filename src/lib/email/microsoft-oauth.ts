import "server-only";
import { createHash } from "node:crypto";
import { decryptSecret, encryptSecret, randomToken } from "./crypto";
import { emailCollection, ensureEmailIndexes } from "./mongo";
import { recordEmailAudit } from "./audit";
import { EmailModuleError, type EmailAdmin } from "./auth";
import { upsertOAuthAccount, type EmailAccountDocument } from "./accounts";

/**
 * Microsoft identity platform (v2.0) authorization-code flow with PKCE for Microsoft Graph mail.
 * Server-only. Supports personal Microsoft accounts (Outlook.com/Hotmail/Live) and work/school
 * (Microsoft 365) depending on MICROSOFT_TENANT_ID ("common" = both).
 */

export const MICROSOFT_SCOPES = ["openid", "email", "profile", "offline_access", "https://graph.microsoft.com/User.Read", "https://graph.microsoft.com/Mail.ReadWrite", "https://graph.microsoft.com/Mail.Send"];

export interface MicrosoftOAuthConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  tenant: string;
}

export function microsoftOAuthConfig(): MicrosoftOAuthConfig {
  return {
    clientId: process.env.MICROSOFT_CLIENT_ID || "",
    clientSecret: process.env.MICROSOFT_CLIENT_SECRET || "",
    redirectUri: process.env.MICROSOFT_REDIRECT_URI || "",
    tenant: process.env.MICROSOFT_TENANT_ID || "common",
  };
}

export function microsoftOAuthConfigured(config = microsoftOAuthConfig()): boolean {
  return Boolean(config.clientId && config.clientSecret && config.redirectUri && /^(common|organizations|consumers|[0-9a-f-]{36}|[a-z0-9.-]+\.[a-z]{2,})$/i.test(config.tenant));
}

function requireConfig(): MicrosoftOAuthConfig {
  const config = microsoftOAuthConfig();
  if (!microsoftOAuthConfigured(config)) throw new EmailModuleError(503, "Microsoft sign-in is not configured on this server", "OAUTH_NOT_CONFIGURED");
  return config;
}

function authority(config: MicrosoftOAuthConfig): string {
  return `https://login.microsoftonline.com/${encodeURIComponent(config.tenant)}/oauth2/v2.0`;
}

interface OAuthStateDoc {
  _id: string;
  state: string;
  provider: "microsoft";
  accountId?: string;
  adminUserId: string;
  workspaceId?: string;
  codeVerifier: string;
  expiresAt: Date;
  createdAt: Date;
}

export interface MicrosoftTokenSet {
  accessToken: string;
  refreshToken: string;
  /** epoch ms */
  expiresAt: number;
}

type FetchLike = typeof fetch;
let fetchImpl: FetchLike = (...args) => fetch(...args);

/** Test seam for mocking the Microsoft identity platform and Graph. */
export function setMicrosoftFetchForTesting(impl: FetchLike | null): void {
  fetchImpl = impl ?? ((...args) => fetch(...args));
}

export async function startMicrosoftOAuth(admin: EmailAdmin, options: { accountId?: string; loginHint?: string } = {}): Promise<string> {
  const config = requireConfig();
  await ensureEmailIndexes();
  const state = randomToken(32);
  const codeVerifier = randomToken(48);
  const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");
  await (await emailCollection<OAuthStateDoc>("email_oauth_states")).insertOne({
    _id: randomToken(16),
    state,
    provider: "microsoft",
    ...(options.accountId ? { accountId: options.accountId } : {}),
    adminUserId: admin.id,
    ...(admin.workspaceId ? { workspaceId: admin.workspaceId } : {}),
    codeVerifier,
    expiresAt: new Date(Date.now() + 10 * 60_000),
    createdAt: new Date(),
  });
  const url = new URL(`${authority(config)}/authorize`);
  url.searchParams.set("client_id", config.clientId);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("redirect_uri", config.redirectUri);
  url.searchParams.set("response_mode", "query");
  url.searchParams.set("scope", MICROSOFT_SCOPES.join(" "));
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("prompt", "select_account");
  if (options.loginHint && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(options.loginHint)) url.searchParams.set("login_hint", options.loginHint);
  return url.toString();
}

async function tokenRequest(config: MicrosoftOAuthConfig, body: Record<string, string>): Promise<MicrosoftTokenSet> {
  const response = await fetchImpl(`${authority(config)}/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({ client_id: config.clientId, client_secret: config.clientSecret, scope: MICROSOFT_SCOPES.join(" "), ...body }).toString(),
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  });
  const json = (await response.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; expires_in?: number; error?: string };
  if (!response.ok || !json.access_token) {
    if (json.error === "invalid_grant" || json.error === "interaction_required") throw new EmailModuleError(401, "Microsoft account needs to be reconnected", "REAUTH_REQUIRED");
    throw new EmailModuleError(502, "Microsoft token request failed", "OAUTH_TOKEN_FAILED");
  }
  if (!json.refresh_token && !body.refresh_token) throw new EmailModuleError(502, "Microsoft did not return a refresh token (offline_access consent missing)", "OAUTH_TOKEN_FAILED");
  return {
    accessToken: json.access_token,
    // Microsoft rotates refresh tokens: always persist the newest one; keep the old only if none returned.
    refreshToken: json.refresh_token ?? body.refresh_token ?? "",
    expiresAt: Date.now() + Math.max(60, json.expires_in ?? 3600) * 1000,
  };
}

async function fetchMicrosoftIdentity(accessToken: string): Promise<{ email: string; displayName?: string }> {
  const response = await fetchImpl("https://graph.microsoft.com/v1.0/me?$select=mail,userPrincipalName,displayName", {
    headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" },
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new EmailModuleError(502, "Unable to verify Microsoft account identity", "OAUTH_IDENTITY_FAILED");
  const me = (await response.json()) as { mail?: string | null; userPrincipalName?: string; displayName?: string };
  const email = (me.mail || me.userPrincipalName || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new EmailModuleError(502, "Microsoft account has no mailbox address", "OAUTH_IDENTITY_FAILED");
  return { email, ...(me.displayName ? { displayName: me.displayName } : {}) };
}

/** Validates single-use state bound to the same admin (and workspace), exchanges the code with PKCE, verifies identity, stores encrypted tokens. */
export async function completeMicrosoftOAuth(admin: EmailAdmin, input: { state: string; code: string }): Promise<{ accountId: string; emailAddress: string }> {
  const config = requireConfig();
  if (!input.state || !input.code || input.state.length > 200 || input.code.length > 4000) throw new EmailModuleError(400, "Missing OAuth state or code", "OAUTH_STATE");
  await ensureEmailIndexes();
  const states = await emailCollection<OAuthStateDoc>("email_oauth_states");
  // Atomically consume: a replayed state finds nothing.
  const record = await states.findOneAndDelete({ state: input.state, provider: "microsoft" });
  if (!record || record.expiresAt.getTime() < Date.now() || record.adminUserId !== admin.id || (record.workspaceId ?? undefined) !== (admin.workspaceId ?? undefined)) {
    throw new EmailModuleError(400, "Invalid or expired OAuth state", "OAUTH_STATE");
  }
  const tokens = await tokenRequest(config, { grant_type: "authorization_code", code: input.code, redirect_uri: config.redirectUri, code_verifier: record.codeVerifier });
  const identity = await fetchMicrosoftIdentity(tokens.accessToken);
  const accountId = await upsertOAuthAccount({
    provider: "microsoft",
    emailAddress: identity.email,
    displayName: identity.displayName,
    authMethod: "oauth2-microsoft",
    credentialsEncrypted: encryptSecret(JSON.stringify(tokens)),
    tokenExpiry: new Date(tokens.expiresAt),
    admin,
    ...(record.accountId ? { expectedAccountId: record.accountId } : {}),
  });
  await recordEmailAudit({ accountId, action: "oauth.connect", summary: "Microsoft OAuth connected" }, admin);
  return { accountId, emailAddress: identity.email };
}

export function readMicrosoftTokens(account: EmailAccountDocument): MicrosoftTokenSet {
  if (!account.credentialsEncrypted) throw new EmailModuleError(401, "Microsoft account is not connected", "REAUTH_REQUIRED");
  const parsed = JSON.parse(decryptSecret(account.credentialsEncrypted)) as Partial<MicrosoftTokenSet>;
  if (!parsed.refreshToken) throw new EmailModuleError(401, "Microsoft account is not connected", "REAUTH_REQUIRED");
  return { accessToken: parsed.accessToken ?? "", refreshToken: parsed.refreshToken, expiresAt: parsed.expiresAt ?? 0 };
}

export async function markMicrosoftReauthRequired(accountId: string): Promise<void> {
  const accounts = await emailCollection<EmailAccountDocument>("email_accounts");
  await accounts.updateOne({ _id: accountId }, { $set: { needsReauthentication: true, status: "error", lastError: "Microsoft account needs to be reconnected", updatedAt: new Date() } });
}

/**
 * Returns a valid access token, refreshing (with rotation) when it expires within 2 minutes.
 * Uses compare-and-set on the encrypted blob so concurrent refreshes never overwrite a newer token.
 */
export async function getMicrosoftAccessToken(account: EmailAccountDocument): Promise<string> {
  const current = readMicrosoftTokens(account);
  if (current.accessToken && current.expiresAt - Date.now() > 120_000) return current.accessToken;
  const config = requireConfig();
  let refreshed: MicrosoftTokenSet;
  try {
    refreshed = await tokenRequest(config, { grant_type: "refresh_token", refresh_token: current.refreshToken });
  } catch (error) {
    if (error instanceof EmailModuleError && error.code === "REAUTH_REQUIRED") await markMicrosoftReauthRequired(account._id);
    throw error;
  }
  const accounts = await emailCollection<EmailAccountDocument>("email_accounts");
  const encrypted = encryptSecret(JSON.stringify(refreshed));
  const updated = await accounts.updateOne(
    { _id: account._id, credentialsEncrypted: account.credentialsEncrypted },
    { $set: { credentialsEncrypted: encrypted, oauthTokenExpiry: new Date(refreshed.expiresAt), needsReauthentication: false, updatedAt: new Date() } },
  );
  if (updated.modifiedCount === 0) {
    // Another request rotated first; use its token if still valid.
    const latest = await accounts.findOne({ _id: account._id });
    if (latest?.credentialsEncrypted && latest.credentialsEncrypted !== account.credentialsEncrypted) {
      const tokens = readMicrosoftTokens(latest);
      if (tokens.accessToken && tokens.expiresAt > Date.now()) return tokens.accessToken;
    }
  }
  account.credentialsEncrypted = encrypted;
  return refreshed.accessToken;
}
