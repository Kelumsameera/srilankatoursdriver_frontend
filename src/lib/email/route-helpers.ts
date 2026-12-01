import "server-only";
import { assertEmailCsrf, jsonError, noStoreHeaders, requireEmailAdmin, type EmailAdmin, type EmailPermission } from "./auth";
import { checkEmailRateLimit } from "./rate-limit";
import { authorizeAccountForAdmin, type AuthorizedAccount } from "./account-access";

interface RouteOptions {
  mutate?: boolean;
  rateLimit?: { key: string; limit: number; windowMs: number };
}

async function applyRateLimit(options: RouteOptions, admin: EmailAdmin): Promise<Response | null> {
  if (!options.rateLimit) return null;
  const limit = await checkEmailRateLimit(`${options.rateLimit.key}:${admin.id}`, options.rateLimit.limit, options.rateLimit.windowMs);
  if (limit.allowed) return null;
  return Response.json({ success: false, message: "Rate limit exceeded", code: "RATE_LIMITED" }, { status: 429, headers: { ...noStoreHeaders(), "retry-after": String(Math.ceil(limit.retryAfterMs / 1000)) } });
}

/** Non-account route: CSRF (for mutations) → admin session + RBAC → rate limit → handler. */
export async function emailRoute<T>(request: Request, permission: EmailPermission, handler: (admin: EmailAdmin) => Promise<T>, options: RouteOptions = {}): Promise<Response> {
  try {
    if (options.mutate !== false) assertEmailCsrf(request);
    const admin = await requireEmailAdmin(request, permission);
    const limited = await applyRateLimit(options, admin);
    if (limited) return limited;
    const data = await handler(admin);
    return Response.json({ success: true, data }, { headers: noStoreHeaders() });
  } catch (error) {
    return jsonError(error);
  }
}

/**
 * Account-scoped route: CSRF (for mutations) → admin session + RBAC → account ownership/workspace
 * authorization → rate limit → handler. The handler only receives an AuthorizedAccount.
 */
export async function emailAccountRoute<T>(
  request: Request,
  permission: EmailPermission,
  accountId: string,
  handler: (access: AuthorizedAccount, admin: EmailAdmin) => Promise<T>,
  options: RouteOptions = {},
): Promise<Response> {
  try {
    if (options.mutate !== false) assertEmailCsrf(request);
    const admin = await requireEmailAdmin(request, permission);
    const access = await authorizeAccountForAdmin(accountId, admin, permission);
    const limited = await applyRateLimit(options, admin);
    if (limited) return limited;
    const data = await handler(access, admin);
    return Response.json({ success: true, data }, { headers: noStoreHeaders() });
  } catch (error) {
    return jsonError(error);
  }
}

export function ok(data: unknown, status = 200) {
  return Response.json({ success: true, data }, { status, headers: noStoreHeaders() });
}
