import "server-only";
import { createHash } from "node:crypto";
import { OAuth2Client, CodeChallengeMethod } from "google-auth-library";
import { getAccountDocument, upsertOAuthAccount } from "./accounts";
import { emailCollection, ensureEmailIndexes } from "./mongo";
import { encryptSecret, randomToken } from "./crypto";
import { googleOAuthConfig } from "./env";
import { recordEmailAudit } from "./audit";
import { EmailModuleError, type EmailAdmin } from "./auth";

const GMAIL_SCOPES = [
  "https://www.googleapis.com/auth/gmail.modify",
  "https://www.googleapis.com/auth/gmail.send",
  "https://www.googleapis.com/auth/userinfo.email",
];

interface OAuthStateDoc {
  _id: string;
  state: string;
  provider?: "google" | "microsoft";
  /** Present only when reconnecting a specific existing account. */
  accountId?: string;
  adminUserId: string;
  workspaceId?: string;
  codeVerifier: string;
  expiresAt: Date;
  createdAt: Date;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Starts Google OAuth for ANY Gmail / Google Workspace mailbox (no fixed address).
 * When `accountId` is given the caller must already have authorized that account (reconnect).
 */
export async function startGoogleOAuth(admin: EmailAdmin, options: { accountId?: string; loginHint?: string } = {}): Promise<string> {
  const config = googleOAuthConfig();
  if (!config.clientId || !config.clientSecret || !config.redirectUri) throw new EmailModuleError(503, "Google sign-in is not configured on this server", "OAUTH_NOT_CONFIGURED");
  await ensureEmailIndexes();
  const state = randomToken(32);
  const codeVerifier = randomToken(48);
  const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");
  await (await emailCollection<OAuthStateDoc>("email_oauth_states")).insertOne({
    _id: randomToken(16),
    state,
    provider: "google",
    ...(options.accountId ? { accountId: options.accountId } : {}),
    adminUserId: admin.id,
    ...(admin.workspaceId ? { workspaceId: admin.workspaceId } : {}),
    codeVerifier,
    expiresAt: new Date(Date.now() + 10 * 60_000),
    createdAt: new Date(),
  });
  const client = new OAuth2Client(config.clientId, config.clientSecret, config.redirectUri);
  const loginHint = options.loginHint && EMAIL_PATTERN.test(options.loginHint) ? options.loginHint : undefined;
  return client.generateAuthUrl({
    access_type: "offline",
    prompt: "consent",
    scope: GMAIL_SCOPES,
    state,
    include_granted_scopes: true,
    code_challenge: codeChallenge,
    code_challenge_method: CodeChallengeMethod.S256,
    ...(loginHint ? { login_hint: loginHint } : {}),
  });
}

export async function completeGoogleOAuth(admin: EmailAdmin, input: { state: string; code: string }): Promise<{ accountId: string; emailAddress: string }> {
  const config = googleOAuthConfig();
  if (!config.clientId || !config.clientSecret || !config.redirectUri) throw new EmailModuleError(503, "Google sign-in is not configured on this server", "OAUTH_NOT_CONFIGURED");
  await ensureEmailIndexes();
  const states = await emailCollection<OAuthStateDoc>("email_oauth_states");
  // Atomic single-use consume: concurrent callbacks with the same state cannot both succeed.
  const record = await states.findOneAndDelete({ state: input.state, provider: { $ne: "microsoft" } });
  if (!record || record.provider === "microsoft" || record.expiresAt.getTime() < Date.now() || record.adminUserId !== admin.id || (record.workspaceId ?? undefined) !== (admin.workspaceId ?? undefined)) {
    throw new EmailModuleError(400, "Invalid or expired OAuth state", "OAUTH_STATE");
  }

  const client = new OAuth2Client(config.clientId, config.clientSecret, config.redirectUri);
  const tokenResponse = await client.getToken({ code: input.code, codeVerifier: record.codeVerifier });
  const tokens = tokenResponse.tokens;
  if (!tokens.refresh_token) throw new Error("Google did not return a refresh token; revoke app access and reconnect with consent");
  client.setCredentials(tokens);
  const profileResponse = await client.request<{ email?: string; verified_email?: boolean; name?: string }>({ url: "https://www.googleapis.com/oauth2/v2/userinfo" });
  const email = profileResponse.data.email?.toLowerCase();
  if (!email) throw new Error("Google did not return an email address");
  if (profileResponse.data.verified_email === false) throw new Error("Gmail address is not verified");
  if (record.accountId) {
    const expected = await getAccountDocument(record.accountId);
    if (!expected || expected.provider !== "gmail" || expected.emailAddress.toLowerCase() !== email) throw new Error("Unexpected Gmail account; the signed-in Google account does not match the account being reconnected");
  }
  const accountId = await upsertOAuthAccount({
    provider: "gmail",
    emailAddress: email,
    displayName: profileResponse.data.name,
    authMethod: "oauth2-google",
    credentialsEncrypted: encryptSecret(JSON.stringify({ refreshToken: tokens.refresh_token })),
    admin,
    ...(record.accountId ? { expectedAccountId: record.accountId } : {}),
  });
  await recordEmailAudit({ accountId, action: "oauth.connect", summary: "Gmail OAuth connected" }, admin);
  return { accountId, emailAddress: email };
}

export async function revokeGoogleToken(refreshToken: string): Promise<void> {
  const config = googleOAuthConfig();
  const client = new OAuth2Client(config.clientId, config.clientSecret, config.redirectUri);
  await client.revokeToken(refreshToken);
}
