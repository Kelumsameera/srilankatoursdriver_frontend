import "server-only";
import { timingSafeEqual } from "node:crypto";
import { hasEmailCapability, hasPermission, EmailModuleError, type EmailAdmin, type EmailPermission } from "./auth";
import { getAccountDocument, type EmailAccountDocument } from "./accounts";
import { emailCollection } from "./mongo";

/**
 * Account-level authorization (ownership + workspace isolation + RBAC).
 *
 * Policy (documented in docs/email-oauth-setup.md):
 * 1. The admin must hold the requested permission (checked here again, defense in depth).
 * 2. Workspace isolation: an account bound to a workspace is only visible to admins of that
 *    same workspace. Wildcard permissions ("*", "email:*") never cross workspaces.
 * 3. Owner scoping: the owner may use their account. A non-owner in the same workspace needs
 *    full email authority ("*" or "email:*"). Read-only admins never see other admins' accounts.
 * 4. Legacy accounts (no ownerId): never silently assigned. Only full email authority admins, or
 *    admins listed in EMAIL_LEGACY_ACCOUNT_USER_IDS / EMAIL_LEGACY_ACCOUNT_EMAILS, may use them.
 *    A full-authority admin can claim one explicitly (claimLegacyAccount) to set ownership.
 */

export type EmailAccessActor = { kind: "admin"; admin: EmailAdmin } | { kind: "internal"; job: InternalJob };

export type InternalJob = "scheduled-sync";

/** Proof that an account was authorized for a specific actor + permission. Unforgeable outside this module. */
export interface AuthorizedAccount {
  readonly account: EmailAccountDocument;
  readonly actor: EmailAccessActor;
  readonly permission: EmailPermission;
}

const issuedAccess = new WeakSet<object>();
const issuedInternal = new WeakSet<object>();

export interface TrustedInternalContext {
  readonly job: InternalJob;
}

function issue(account: EmailAccountDocument, actor: EmailAccessActor, permission: EmailPermission): AuthorizedAccount {
  const access = Object.freeze({ account, actor, permission });
  issuedAccess.add(access);
  return access;
}

/** True only for objects returned by this module's authorize* functions (JSON/request data can never pass). */
export function isAuthorizedAccount(value: unknown): value is AuthorizedAccount {
  return typeof value === "object" && value !== null && issuedAccess.has(value);
}

export function assertAuthorizedAccount(value: unknown, permission?: EmailPermission): AuthorizedAccount {
  if (!isAuthorizedAccount(value)) throw new EmailModuleError(403, "Email account access was not authorized", "FORBIDDEN");
  if (permission && value.actor.kind === "admin" && !adminHasPermission(value.actor.admin, permission)) {
    throw new EmailModuleError(403, `Missing permission: ${permission}`, "FORBIDDEN");
  }
  if (permission && value.actor.kind === "internal" && permission !== "email:sync" && permission !== "email:read") {
    throw new EmailModuleError(403, "Internal jobs may only synchronize", "FORBIDDEN");
  }
  return value;
}

function adminHasPermission(admin: EmailAdmin, permission: EmailPermission): boolean {
  if (permission === "contacts:read" || permission === "contacts:update") return hasPermission(admin.permissions, permission);
  return hasEmailCapability(admin, permission);
}

function hasFullEmailAuthority(admin: EmailAdmin): boolean {
  return admin.permissions.includes("*") || admin.permissions.includes("email:*");
}

function parseList(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
}

function isLegacyAllowlisted(admin: EmailAdmin): boolean {
  return parseList(process.env.EMAIL_LEGACY_ACCOUNT_USER_IDS).includes(admin.id.toLowerCase()) || parseList(process.env.EMAIL_LEGACY_ACCOUNT_EMAILS).includes(admin.email.toLowerCase());
}

export function isAccountAccessibleToAdmin(account: EmailAccountDocument, admin: EmailAdmin, permission: EmailPermission): boolean {
  if (!adminHasPermission(admin, permission)) return false;

  // Workspace isolation (never bypassed by wildcards).
  if (account.workspaceId && account.workspaceId !== admin.workspaceId) return false;
  if (!account.workspaceId && account.ownerId && admin.workspaceId && account.ownerId !== admin.id) return false;

  if (account.ownerId) {
    if (account.ownerId === admin.id) return true;
    return hasFullEmailAuthority(admin);
  }

  // Legacy account with no owner.
  return hasFullEmailAuthority(admin) || isLegacyAllowlisted(admin);
}

/** Authorize an admin for one account + permission. 404 and 403 are indistinguishable to avoid account enumeration. */
export async function authorizeAccountForAdmin(accountId: string, admin: EmailAdmin, permission: EmailPermission): Promise<AuthorizedAccount> {
  if (typeof accountId !== "string" || !accountId || accountId.length > 128) throw new EmailModuleError(404, "Email account not found", "NOT_FOUND");
  const account = await getAccountDocument(accountId);
  if (!account || !isAccountAccessibleToAdmin(account, admin, permission)) {
    throw new EmailModuleError(404, "Email account not found", "NOT_FOUND");
  }
  return issue(account, { kind: "admin", admin }, permission);
}

/** Backward-compatible helper returning the account document after authorization. */
export async function requireAccountForAdmin(accountId: string, admin: EmailAdmin, permission: EmailPermission): Promise<EmailAccountDocument> {
  return (await authorizeAccountForAdmin(accountId, admin, permission)).account;
}

export function canAccessAccount(account: EmailAccountDocument, admin: EmailAdmin, permission: EmailPermission = "email:read"): boolean {
  return isAccountAccessibleToAdmin(account, admin, permission);
}

/* ───────────── Trusted internal (scheduled) execution ───────────── */

/**
 * Builds a trusted context for scheduled synchronization ONLY when the request carries the
 * server-side secret (EMAIL_SYNC_CRON_SECRET, or Vercel's CRON_SECRET) as a Bearer token.
 * Nothing from the request body/query can produce this context.
 */
export function createTrustedSyncContext(request: Request): TrustedInternalContext {
  const secret = process.env.EMAIL_SYNC_CRON_SECRET || process.env.CRON_SECRET;
  if (!secret || secret.length < 32) throw new EmailModuleError(503, "Scheduled synchronization is not configured", "SYNC_NOT_CONFIGURED");
  const header = request.headers.get("authorization") ?? "";
  const provided = header.startsWith("Bearer ") ? header.slice(7) : "";
  const a = Buffer.from(provided);
  const b = Buffer.from(secret);
  if (a.length !== b.length || !timingSafeEqual(a, b)) throw new EmailModuleError(401, "Unauthorized", "UNAUTHENTICATED");
  const context = Object.freeze({ job: "scheduled-sync" as const });
  issuedInternal.add(context);
  return context;
}

export function isTrustedInternalContext(value: unknown): value is TrustedInternalContext {
  return typeof value === "object" && value !== null && issuedInternal.has(value);
}

export async function authorizeAccountForInternalJob(accountId: string, context: TrustedInternalContext): Promise<AuthorizedAccount> {
  if (!isTrustedInternalContext(context)) throw new EmailModuleError(403, "Untrusted internal context", "FORBIDDEN");
  const account = await getAccountDocument(accountId);
  if (!account) throw new EmailModuleError(404, "Email account not found", "NOT_FOUND");
  return issue(account, { kind: "internal", job: context.job }, "email:sync");
}

/** Explicit legacy migration: a full-authority admin claims an unowned account into their ownership/workspace. */
export async function claimLegacyAccount(accountId: string, admin: EmailAdmin): Promise<boolean> {
  if (!hasFullEmailAuthority(admin) || !adminHasPermission(admin, "email:credentials")) throw new EmailModuleError(403, "Missing permission: email:credentials", "FORBIDDEN");
  const collection = await emailCollection<EmailAccountDocument>("email_accounts");
  const result = await collection.updateOne(
    { _id: accountId, ownerId: { $exists: false }, workspaceId: { $exists: false } },
    { $set: { ownerId: admin.id, ...(admin.workspaceId ? { workspaceId: admin.workspaceId } : {}), updatedAt: new Date() } },
  );
  return result.modifiedCount === 1;
}

/** Filter for listing: returns only accounts the admin may read. */
export function filterAccessibleAccounts<T extends EmailAccountDocument>(accounts: T[], admin: EmailAdmin): T[] {
  return accounts.filter((account) => isAccountAccessibleToAdmin(account, admin, "email:read"));
}

/** Mongo prefilter narrowing the candidate set (final decision still made by isAccountAccessibleToAdmin). */
export function accountScopeFilter(admin: EmailAdmin): Record<string, unknown> {
  if (admin.workspaceId) return { $or: [{ workspaceId: admin.workspaceId }, { workspaceId: { $exists: false } }] };
  return { workspaceId: { $exists: false } };
}
