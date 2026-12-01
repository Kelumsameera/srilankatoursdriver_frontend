import "server-only";

import { SERVER_API_URL } from "@/lib/config";
import { emailModuleEnabled } from "./env";

/* ───────────── Email Permissions ───────────── */

export type EmailCapability = "email:read" | "email:manage" | "email:send" | "email:delete" | "email:credentials" | "email:templates" | "email:signatures" | "email:sync" | "email:ai";

export type EmailPermission = EmailCapability | "contacts:read" | "contacts:update";

/* ───────────── Admin Types ───────────── */

export interface EmailAdmin {
  id: string;
  name: string;
  email: string;
  roleName?: string;
  permissions: string[];
  /** Authorized workspace/organization scope for account ownership + isolation. */
  workspaceId?: string;
}

/* ───────────── Email Module Error ───────────── */

export class EmailModuleError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
  ) {
    super(message);
    this.name = "EmailModuleError";
  }
}

/* ───────────── Permission Checking ───────────── */

export function hasPermission(granted: readonly string[], required: string): boolean {
  if (granted.includes("*")) {
    return true;
  }

  if (granted.includes(required)) {
    return true;
  }

  const [module] = required.split(":");

  return granted.includes(`${module}:*`);
}

/* ───────────── Email Capability Checking ───────────── */

export function hasEmailCapability(admin: EmailAdmin, capability: EmailCapability): boolean {
  const granted = admin.permissions;

  // Full access or explicitly granted capability.
  if (granted.includes("*") || granted.includes("email:*") || granted.includes(capability)) {
    return true;
  }

  // Backward-compatible email reading permissions.
  if (capability === "email:read") {
    return hasPermission(granted, "contacts:read") || hasPermission(granted, "contacts:update");
  }

  // Backward-compatible email management permissions.
  // Supports drafts, folders, preferences and message organization.
  if (capability === "email:manage") {
    return hasPermission(granted, "contacts:update") || isExplicitlyAllowed(admin, capability);
  }

  // Sensitive email operations require explicit permission
  // or environment-based allowlisting.
  if (isExplicitlyAllowed(admin, capability)) {
    return true;
  }

  return false;
}

/* ───────────── Environment Allowlist ───────────── */

function isExplicitlyAllowed(admin: EmailAdmin, capability: EmailCapability): boolean {
  const key = capability.slice("email:".length).toUpperCase();

  const allowedUserIds = parseList(process.env[`EMAIL_${key}_USER_IDS`]);

  const allowedEmails = parseList(process.env[`EMAIL_${key}_EMAILS`]);

  return allowedUserIds.includes(admin.id.toLowerCase()) || allowedEmails.includes(admin.email.toLowerCase());
}

function parseList(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
}

/* ───────────── Server-side Admin Authorization ───────────── */

/**
 * Verify the existing admin session and permissions.
 * Never trust client-side role checks.
 */
export async function requireEmailAdmin(request: Request, permission: EmailPermission): Promise<EmailAdmin> {
  if (!emailModuleEnabled()) {
    throw new EmailModuleError(503, "Email Management is disabled", "EMAIL_MODULE_DISABLED");
  }

  const cookie = request.headers.get("cookie") ?? "";

  if (!cookie) {
    throw new EmailModuleError(401, "Admin session required", "UNAUTHENTICATED");
  }

  const response = await fetch(`${SERVER_API_URL}/auth/me`, {
    method: "GET",
    headers: {
      cookie,
      accept: "application/json",
    },
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(8_000),
  }).catch(() => {
    throw new EmailModuleError(503, "Unable to verify admin session", "AUTH_UNAVAILABLE");
  });

  if (!response.ok) {
    throw new EmailModuleError(401, "Admin session expired or invalid", "UNAUTHENTICATED");
  }

  const json = (await response.json().catch(() => null)) as {
    success?: boolean;
    data?: {
      user?: unknown;
    };
  } | null;

  const user = json?.data?.user as Partial<EmailAdmin> | undefined;

  if (!json?.success || !user?.id || !user.email) {
    throw new EmailModuleError(401, "Admin session expired or invalid", "UNAUTHENTICATED");
  }

  const status = (user as { status?: string }).status;

  if (status && status !== "active") {
    throw new EmailModuleError(403, "Admin account is not active", "FORBIDDEN");
  }

  const permissions = Array.isArray(user.permissions) ? user.permissions.filter((permission): permission is string => typeof permission === "string") : [];

  const admin: EmailAdmin = {
    id: String(user.id),
    name: String(user.name ?? ""),
    email: String(user.email).toLowerCase(),

    roleName: typeof user.roleName === "string" ? user.roleName : undefined,

    permissions,

    workspaceId:
      typeof (user as { workspaceId?: unknown }).workspaceId === "string"
        ? (user as { workspaceId?: string }).workspaceId
        : typeof (user as { organizationId?: unknown }).organizationId === "string"
          ? (user as { organizationId?: string }).organizationId
          : undefined,
  };

  const allowed = permission === "contacts:read" || permission === "contacts:update" ? hasPermission(permissions, permission) : hasEmailCapability(admin, permission);

  if (!allowed) {
    throw new EmailModuleError(403, `Missing permission: ${permission}`, "FORBIDDEN");
  }

  return admin;
}

/* ───────────── CSRF Protection ───────────── */

/**
 * Same-origin and custom header CSRF protection
 * for state-changing email API requests.
 */
export function assertEmailCsrf(request: Request): void {
  const method = request.method.toUpperCase();

  // Read-only requests do not require CSRF validation.
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
    return;
  }

  const requestedWith = request.headers.get("x-requested-with") ?? "";

  if (!requestedWith) {
    throw new EmailModuleError(403, "Missing CSRF header", "CSRF");
  }

  const origin = request.headers.get("origin");

  if (origin) {
    const host = request.headers.get("x-forwarded-host") || request.headers.get("host") || new URL(request.url).host;

    let originHost = "";

    try {
      originHost = new URL(origin).host;
    } catch {
      throw new EmailModuleError(403, "Invalid origin", "CSRF");
    }

    if (originHost !== host) {
      throw new EmailModuleError(403, "Cross-site request blocked", "CSRF");
    }
  }

  const fetchSite = request.headers.get("sec-fetch-site");

  if (fetchSite === "cross-site") {
    throw new EmailModuleError(403, "Cross-site request blocked", "CSRF");
  }
}

/* ───────────── Security Headers ───────────── */

export function noStoreHeaders(extra: Record<string, string> = {}) {
  return {
    "cache-control": "no-store, no-cache, must-revalidate, private",

    "x-content-type-options": "nosniff",

    ...extra,
  };
}

/* ───────────── Safe JSON Request Reader ───────────── */

export async function readJson(request: Request, maxBytes = 2_000_000): Promise<unknown> {
  const length = Number(request.headers.get("content-length") ?? 0);

  if (length > maxBytes) {
    throw new EmailModuleError(413, "Request is too large", "REQUEST_TOO_LARGE");
  }

  const text = await request.text();

  const actualSize = new TextEncoder().encode(text).length;

  if (actualSize > maxBytes) {
    throw new EmailModuleError(413, "Request is too large", "REQUEST_TOO_LARGE");
  }

  try {
    return text ? JSON.parse(text) : {};
  } catch {
    throw new EmailModuleError(400, "Invalid JSON", "INVALID_JSON");
  }
}

/* ───────────── API Error Response ───────────── */

export function jsonError(error: unknown): Response {
  if (error instanceof EmailModuleError) {
    return Response.json(
      {
        success: false,
        message: error.message,
        code: error.code,
      },
      {
        status: error.status,
        headers: noStoreHeaders(),
      },
    );
  }

  const message = error instanceof Error && error.message ? safeErrorMessage(error.message) : "Email operation failed";

  return Response.json(
    {
      success: false,
      message,
      code: "EMAIL_OPERATION_FAILED",
    },
    {
      status: 500,
      headers: noStoreHeaders(),
    },
  );
}

/* ───────────── Error Message Sanitization ───────────── */

export function safeErrorMessage(message: string): string {
  // Avoid exposing commonly formatted credentials or tokens.
  return message.replace(/(password|token|secret|refresh|access|credential)=\S+/gi, "$1=[redacted]").slice(0, 240);
}
