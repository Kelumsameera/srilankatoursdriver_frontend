import "server-only";
import { randomUUID } from "node:crypto";
import { decryptSecret, encryptSecret } from "./crypto";
import { emailCollection, ensureEmailIndexes } from "./mongo";
import { normalizeEmailAddress, safeHeaderValue } from "./sanitize";

import type { EmailAccountPublic, EmailNotificationPreferences, EmailProviderName, EmailSignature, EmailAccountStatus } from "./types";

import { TITAN_EMAIL } from "./env";
import { EmailModuleError, type EmailAdmin } from "./auth";
import type { ValidatedAccountConfig } from "./account-config";
import { accountScopeFilter, filterAccessibleAccounts, isAccountAccessibleToAdmin } from "./account-access";

/* ───────────── Account Document ───────────── */

export interface EmailAccountDocument {
  _id: string;
  /** Universal provider key. Backward-compatible with existing "titan"/"gmail". */
  provider: EmailProviderName;
  emailAddress: string;
  displayName: string;
  status: EmailAccountStatus;
  /** AES-256-GCM encrypted credential JSON. Never returned to clients. */
  credentialsEncrypted?: string;
  /** AES-256-GCM encrypted OAuth token JSON. Never returned to clients. */
  oauthTokensEncrypted?: string;
  /** Owner admin user id for account ownership / IDOR prevention. */
  ownerId?: string;
  /** Authorized workspace/organization scope. */
  workspaceId?: string;
  /** Authentication method used for this account. */
  authMethod?: string;
  /** Incoming secure server configuration. */
  imapServer?: { host: string; port: number; tlsMode: "tls"; username?: string; useSeparateCredentials?: boolean; credentialsEncrypted?: string };
  /** Outgoing secure server configuration. */
  smtpServer?: { host: string; port: number; tlsMode: "tls" | "starttls"; username?: string; useSeparateCredentials?: boolean; credentialsEncrypted?: string };
  /** Folder mappings (provider folder id -> kind/name). */
  folderMappings?: Record<string, { kind?: string; name?: string; path?: string; specialUse?: string }>;
  /** Per-account synchronization state. */
  syncState?: { lastSyncAt?: Date; lastSuccessfulSyncAt?: Date; uidValidity?: string; highestUid?: string; lastError?: string };
  /** Per-account preferences. */
  accountPreferences?: { isDefault?: boolean; appendSent?: boolean; notificationPreferences?: EmailNotificationPreferences };
  /** OAuth token expiry. */
  oauthTokenExpiry?: Date;
  /** Token refresh failure / reauthentication flag. */
  needsReauthentication?: boolean;
  /** Consecutive synchronization failures (drives exponential backoff). */
  syncFailures?: number;
  /** Scheduled sync skips the account until this time. */
  nextSyncAttemptAt?: Date;
  lastSyncAt?: Date;
  lastSuccessfulSyncAt?: Date;
  lastError?: string;
  unreadCount?: number;
  notificationPreferences?: EmailNotificationPreferences;
  sendingIdentity?: string;
  appendSent?: boolean;
  isDefault?: boolean;
  createdAt: Date;
  updatedAt: Date;
}

/* ───────────── Default Preferences ───────────── */

const DEFAULT_NOTIFICATIONS: EmailNotificationPreferences = {
  newEmail: true,
  browser: false,
  sound: false,
  perAccount: true,
};

/* ───────────── List Accounts ───────────── */

export async function listAccounts(admin: EmailAdmin): Promise<EmailAccountPublic[]> {
  await ensureEmailIndexes();

  const collection = await emailCollection<EmailAccountDocument>("email_accounts");

  const candidates = await collection
    .find(accountScopeFilter(admin))
    .sort({
      provider: 1,
      emailAddress: 1,
    })
    .toArray();

  const docs = filterAccessibleAccounts(candidates, admin);

  return Promise.all(docs.map(toPublicAccount));
}

/* ───────────── Get Account Document ───────────── */

export async function getAccountDocument(accountId: string): Promise<EmailAccountDocument | null> {
  await ensureEmailIndexes();

  const collection = await emailCollection<EmailAccountDocument>("email_accounts");

  return collection.findOne({
    _id: accountId,
  });
}

/* ───────────── Require Account ───────────── */

export async function requireAccount(accountId: string): Promise<EmailAccountDocument> {
  const account = await getAccountDocument(accountId);

  if (!account) {
    throw new Error("Email account not found");
  }

  return account;
}

/* ───────────── Public Account ───────────── */

export async function toPublicAccount(account: EmailAccountDocument): Promise<EmailAccountPublic> {
  const signatures = await emailCollection<EmailSignature & { _id?: string }>("email_signatures");

  const signature = await signatures.findOne({
    accountId: account._id,
  });

  return {
    id: account._id,

    provider: account.provider,

    emailAddress: account.emailAddress,

    displayName: account.displayName,

    status: account.status,

    connected: account.status === "connected" && Boolean(account.credentialsEncrypted),

    ...(account.lastSyncAt
      ? {
          lastSyncAt: account.lastSyncAt.toISOString(),
        }
      : {}),

    ...(account.lastSuccessfulSyncAt
      ? {
          lastSuccessfulSyncAt: account.lastSuccessfulSyncAt.toISOString(),
        }
      : {}),

    ...(account.lastError
      ? {
          lastError: account.lastError,
        }
      : {}),

    unreadCount: account.unreadCount ?? 0,

    ...(signature ? { signature } : {}),

    notificationPreferences: account.notificationPreferences ?? DEFAULT_NOTIFICATIONS,

    sendingIdentity: account.sendingIdentity ?? account.emailAddress,

    appendSent: account.appendSent ?? false,

    ...(account.authMethod ? { authMethod: account.authMethod } : {}),

    ...(account.needsReauthentication ? { needsReauthentication: true } : {}),

    ...(account.isDefault ? { isDefault: true } : {}),

    ...(account.imapServer && account.smtpServer
      ? {
          servers: {
            imapHost: account.imapServer.host,
            imapPort: account.imapServer.port,
            ...(account.imapServer.username ? { imapUsername: account.imapServer.username } : {}),
            smtpHost: account.smtpServer.host,
            smtpPort: account.smtpServer.port,
            smtpTlsMode: account.smtpServer.tlsMode,
            ...(account.smtpServer.username ? { smtpUsername: account.smtpServer.username } : {}),
            separateSmtpCredentials: account.smtpServer.useSeparateCredentials === true,
          },
        }
      : {}),

    createdAt: account.createdAt.toISOString(),

    updatedAt: account.updatedAt.toISOString(),
  };
}

/* ───────────── Create or Reconnect Titan Account ───────────── */

/**
 * Creates a new Titan account or reconnects an
 * existing account without creating duplicate records.
 *
 * Existing account IDs and account-scoped data
 * are preserved.
 */
export async function createTitanAccount(input: { emailAddress: string; displayName?: string; password: string; appendSent?: boolean }): Promise<EmailAccountPublic> {
  await ensureEmailIndexes();

  const emailAddress = normalizeEmailAddress(input.emailAddress);

  const displayName = safeHeaderValue(input.displayName || "Sri Lanka Tours Driver", 120);

  if (!input.password) {
    throw new Error("Titan mailbox password or application password is required");
  }

  const collection = await emailCollection<EmailAccountDocument>("email_accounts");

  const now = new Date();

  const credentialsEncrypted = encryptSecret(
    JSON.stringify({
      password: input.password,
    }),
  );

  const filter = {
    provider: "titan" as const,
    emailAddress,
  };

  const update = {
    $set: {
      displayName,

      status: "pending" as const,

      credentialsEncrypted,

      sendingIdentity: emailAddress,

      appendSent: input.appendSent === true,

      updatedAt: now,
    },

    $setOnInsert: {
      _id: randomUUID(),

      provider: "titan" as const,

      emailAddress,

      unreadCount: 0,

      notificationPreferences: DEFAULT_NOTIFICATIONS,

      createdAt: now,
    },

    $unset: {
      lastError: "" as const,
    },
  };

  let account: EmailAccountDocument | null;

  try {
    /*
     * Atomic upsert:
     *
     * Existing account:
     * Update encrypted credentials and settings.
     *
     * New account:
     * Create a new document.
     */
    account = await collection.findOneAndUpdate(filter, update, {
      upsert: true,
      returnDocument: "after",
      includeResultMetadata: false,
    });
  } catch (error) {
    /*
     * Handle duplicate-key races when concurrent
     * requests attempt to create the same account.
     */
    if (typeof error !== "object" || error === null || !("code" in error) || error.code !== 11000) {
      throw error;
    }

    account = await collection.findOneAndUpdate(filter, update, {
      upsert: false,
      returnDocument: "after",
      includeResultMetadata: false,
    });
  }

  if (!account) {
    throw new Error("Unable to connect Titan email account");
  }

  return toPublicAccount(account);
}

/* ───────────── Update Titan Account ───────────── */

export async function updateTitanAccount(
  accountId: string,

  input: {
    displayName?: string;
    password?: string;
    appendSent?: boolean;
  },
): Promise<EmailAccountPublic> {
  const collection = await emailCollection<EmailAccountDocument>("email_accounts");

  const account = await requireAccount(accountId);

  if (account.provider !== "titan") {
    throw new Error("Not a Titan account");
  }

  const set: Record<string, unknown> = {
    updatedAt: new Date(),
  };

  if (input.displayName !== undefined) {
    set.displayName = safeHeaderValue(input.displayName, 120);
  }

  if (input.appendSent !== undefined) {
    set.appendSent = input.appendSent === true;
  }

  if (input.password !== undefined) {
    if (!input.password) {
      throw new Error("Titan password cannot be empty; use disconnect to remove credentials");
    }

    set.credentialsEncrypted = encryptSecret(
      JSON.stringify({
        password: input.password,
      }),
    );

    set.status = "pending";

    await collection.updateOne(
      {
        _id: accountId,
      },
      {
        $set: set,

        $unset: {
          lastError: "",
        },
      },
    );
  } else {
    await collection.updateOne(
      {
        _id: accountId,
      },
      {
        $set: set,
      },
    );
  }

  return toPublicAccount(await requireAccount(accountId));
}

/* ───────────── Account Status ───────────── */

export async function setAccountStatus(accountId: string, status: EmailAccountStatus, error?: string) {
  const collection = await emailCollection<EmailAccountDocument>("email_accounts");

  const now = new Date();

  const set: Record<string, unknown> = {
    status,
    updatedAt: now,
  };

  if (status === "connected") {
    set.lastSyncAt = now;
    set.lastSuccessfulSyncAt = now;
  }

  if (error !== undefined) {
    set.lastError = error;

    await collection.updateOne(
      {
        _id: accountId,
      },
      {
        $set: set,
      },
    );
  } else {
    await collection.updateOne(
      {
        _id: accountId,
      },
      {
        $set: set,

        $unset: {
          lastError: "",
        },
      },
    );
  }
}

/* ───────────── Notification Preferences ───────────── */

export async function updateAccountPreferences(
  accountId: string,

  preferences: Partial<EmailNotificationPreferences>,
) {
  const account = await requireAccount(accountId);

  const merged = {
    ...(account.notificationPreferences ?? DEFAULT_NOTIFICATIONS),

    ...preferences,
  };

  const collection = await emailCollection<EmailAccountDocument>("email_accounts");

  await collection.updateOne(
    {
      _id: accountId,
    },
    {
      $set: {
        notificationPreferences: merged,

        updatedAt: new Date(),
      },
    },
  );
}

/* ───────────── Unread Count ───────────── */

export async function setAccountUnread(
  accountId: string,

  unreadCount: number,
) {
  const collection = await emailCollection<EmailAccountDocument>("email_accounts");

  await collection.updateOne(
    {
      _id: accountId,
    },
    {
      $set: {
        unreadCount,

        updatedAt: new Date(),
      },
    },
  );
}

/* ───────────── Disconnect Account ───────────── */

export async function disconnectAccount(
  accountId: string,

  revoke?: (refreshToken: string) => Promise<void>,
) {
  const account = await requireAccount(accountId);

  let refreshToken: string | undefined;

  if (account.provider === "gmail" && account.credentialsEncrypted) {
    try {
      const parsed = JSON.parse(decryptSecret(account.credentialsEncrypted)) as {
        refreshToken?: string;
      };

      refreshToken = parsed.refreshToken;
    } catch {
      refreshToken = undefined;
    }
  }

  if (refreshToken && revoke) {
    await revoke(refreshToken).catch(() => undefined);
  }

  const collection = await emailCollection<EmailAccountDocument>("email_accounts");

  await collection.updateOne(
    {
      _id: accountId,
    },
    {
      $set: {
        status: "disconnected",

        updatedAt: new Date(),
      },

      $unset: {
        credentialsEncrypted: "",
        // Separate SMTP credentials and OAuth token metadata are removed too; remote mailbox is untouched.
        "smtpServer.credentialsEncrypted": "",
        oauthTokenExpiry: "",
        lastError: "",
      },
    },
  );
}

/* ───────────── Delete Account ───────────── */

export async function deleteAccount(accountId: string) {
  const collection = await emailCollection<EmailAccountDocument>("email_accounts");

  await collection.deleteOne({
    _id: accountId,
  });

  /*
   * Remove orphaned account-scoped application data.
   * Provider mailbox messages remain unchanged.
   */
  const db = await (await import("./mongo")).getEmailDb();

  await Promise.all([
    db.collection("email_signatures").deleteMany({ accountId }),

    db.collection("email_drafts").deleteMany({ accountId }),

    db.collection("email_templates").deleteMany({ accountId }),

    db.collection("email_sync_state").deleteMany({ accountId }),

    db.collection("email_preferences").deleteMany({ accountId }),
  ]);
}

/* ───────────── Get Titan Password ───────────── */

export async function getTitanPassword(account: EmailAccountDocument): Promise<string> {
  if (!account.credentialsEncrypted) {
    const envPassword = process.env.TITAN_PASSWORD;

    if (envPassword && account.emailAddress.toLowerCase() === TITAN_EMAIL) {
      return envPassword;
    }

    throw new Error("Titan account is not connected");
  }

  const parsed = JSON.parse(decryptSecret(account.credentialsEncrypted)) as {
    password?: string;
  };

  if (!parsed.password) {
    throw new Error("Titan account is not connected");
  }

  return parsed.password;
}

/* ───────────── Get Gmail Refresh Token ───────────── */

export async function getGmailRefreshToken(account: EmailAccountDocument): Promise<string> {
  if (!account.credentialsEncrypted) {
    throw new Error("Gmail account is not connected");
  }

  const parsed = JSON.parse(decryptSecret(account.credentialsEncrypted)) as {
    refreshToken?: string;
  };

  if (!parsed.refreshToken) {
    throw new Error("Gmail account is not connected");
  }

  return parsed.refreshToken;
}

/* ───────────── Set Gmail Refresh Token ───────────── */

export async function setGmailRefreshToken(
  accountId: string,

  refreshToken: string,

  emailAddress: string,
) {
  const account = await requireAccount(accountId);

  if (account.provider !== "gmail") {
    throw new Error("Not a Gmail account");
  }

  if (account.emailAddress !== emailAddress.toLowerCase()) {
    throw new Error("Unexpected Gmail account");
  }

  const collection = await emailCollection<EmailAccountDocument>("email_accounts");

  await collection.updateOne(
    {
      _id: accountId,
    },
    {
      $set: {
        credentialsEncrypted: encryptSecret(
          JSON.stringify({
            refreshToken,
          }),
        ),

        status: "connected",

        updatedAt: new Date(),
      },

      $unset: {
        lastError: "",
      },
    },
  );
}

/* ───────────── Universal IMAP/SMTP Accounts ───────────── */

function isDuplicateKeyError(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: number }).code === 11000;
}

function encryptedServerFields(config: ValidatedAccountConfig, existingSmtpCredentials?: string) {
  const smtpCredentials = config.useSeparateSmtpCredentials
    ? config.smtpPassword
      ? encryptSecret(JSON.stringify({ password: config.smtpPassword }))
      : existingSmtpCredentials
    : undefined;
  return {
    imapServer: { host: config.server.imapHost, port: config.server.imapPort, tlsMode: "tls" as const, username: config.imapUsername, useSeparateCredentials: false },
    smtpServer: {
      host: config.server.smtpHost,
      port: config.server.smtpPort,
      tlsMode: config.server.smtpTlsMode ?? "tls",
      username: config.smtpUsername,
      useSeparateCredentials: config.useSeparateSmtpCredentials,
      ...(smtpCredentials ? { credentialsEncrypted: smtpCredentials } : {}),
    },
  };
}

/**
 * Persist an already-validated (and, in the route, already connection-tested) IMAP/SMTP account,
 * owned by the creating admin. Duplicate mailboxes return 409 instead of a second record.
 */
export async function createUniversalAccount(config: ValidatedAccountConfig, owner: { admin: EmailAdmin; authMethod: "password" | "app-password"; appendSent: boolean }): Promise<EmailAccountPublic> {
  await ensureEmailIndexes();
  const collection = await emailCollection<EmailAccountDocument>("email_accounts");
  const now = new Date();
  const accountId = randomUUID();
  const doc: EmailAccountDocument = {
    _id: accountId,
    provider: "imap",
    emailAddress: config.emailAddress,
    displayName: config.displayName,
    status: "pending",
    credentialsEncrypted: encryptSecret(JSON.stringify({ password: config.password })),
    authMethod: owner.authMethod,
    ...encryptedServerFields(config),
    sendingIdentity: config.emailAddress,
    appendSent: owner.appendSent,
    unreadCount: 0,
    notificationPreferences: DEFAULT_NOTIFICATIONS,
    ownerId: owner.admin.id,
    ...(owner.admin.workspaceId ? { workspaceId: owner.admin.workspaceId } : {}),
    createdAt: now,
    updatedAt: now,
  };
  try {
    await collection.insertOne(doc);
  } catch (error) {
    if (isDuplicateKeyError(error)) throw new EmailModuleError(409, "This mailbox is already connected", "ACCOUNT_EXISTS");
    throw error;
  }
  return toPublicAccount(await requireAccount(accountId));
}

/**
 * Update display name / servers / credentials of an IMAP/SMTP account. Omitted passwords keep the
 * stored encrypted values. Any credential or server change resets status to "pending" until re-verified.
 */
export async function updateUniversalAccount(account: EmailAccountDocument, config: ValidatedAccountConfig, options: { appendSent?: boolean; credentialsChanged: boolean }): Promise<void> {
  const collection = await emailCollection<EmailAccountDocument>("email_accounts");
  await collection.updateOne(
    { _id: account._id },
    {
      $set: {
        displayName: config.displayName,
        ...encryptedServerFields(config, account.smtpServer?.credentialsEncrypted),
        ...(config.password ? { credentialsEncrypted: encryptSecret(JSON.stringify({ password: config.password })) } : {}),
        ...(options.appendSent !== undefined ? { appendSent: options.appendSent } : {}),
        ...(options.credentialsChanged ? { status: "pending" as const } : {}),
        updatedAt: new Date(),
      },
    },
  );
}

/* ───────────── OAuth Account Upsert (any number of Google / Microsoft mailboxes) ───────────── */

export interface OAuthAccountUpsert {
  provider: "gmail" | "microsoft";
  emailAddress: string;
  displayName?: string;
  authMethod: "oauth2-google" | "oauth2-microsoft";
  /** Already-encrypted token JSON (AES-256-GCM). */
  credentialsEncrypted: string;
  tokenExpiry?: Date;
  admin: EmailAdmin;
  /** When reconnecting a specific account, the verified identity must match it. */
  expectedAccountId?: string;
}

/**
 * Find-or-create the account for a *verified* OAuth identity.
 * - New mailbox: owned by the connecting admin (and their workspace).
 * - Existing mailbox: tokens are replaced only if this admin is authorized for it; otherwise 409
 *   (one record per provider mailbox; never duplicated, never silently reassigned).
 */
export async function upsertOAuthAccount(input: OAuthAccountUpsert): Promise<string> {
  await ensureEmailIndexes();
  const emailAddress = normalizeEmailAddress(input.emailAddress);
  const collection = await emailCollection<EmailAccountDocument>("email_accounts");
  const existing = await collection.findOne({ provider: input.provider, emailAddress });
  const now = new Date();
  if (input.expectedAccountId && existing?._id !== input.expectedAccountId) {
    throw new EmailModuleError(409, "The signed-in account does not match the account being reconnected", "OAUTH_IDENTITY_MISMATCH");
  }
  const tokenFields = {
    credentialsEncrypted: input.credentialsEncrypted,
    authMethod: input.authMethod,
    status: "connected" as const,
    needsReauthentication: false,
    ...(input.tokenExpiry ? { oauthTokenExpiry: input.tokenExpiry } : {}),
    updatedAt: now,
  };
  if (existing) {
    if (!isAccountAccessibleToAdmin(existing, input.admin, "email:credentials")) {
      throw new EmailModuleError(409, "This mailbox is already connected by another administrator", "ACCOUNT_EXISTS");
    }
    await collection.updateOne({ _id: existing._id }, { $set: tokenFields, $unset: { lastError: "" } });
    return existing._id;
  }
  const _id = randomUUID();
  await collection.insertOne({
    _id,
    provider: input.provider,
    emailAddress,
    displayName: safeHeaderValue(input.displayName || emailAddress, 120),
    ...tokenFields,
    ownerId: input.admin.id,
    ...(input.admin.workspaceId ? { workspaceId: input.admin.workspaceId } : {}),
    unreadCount: 0,
    notificationPreferences: DEFAULT_NOTIFICATIONS,
    sendingIdentity: emailAddress,
    appendSent: false,
    createdAt: now,
  } as EmailAccountDocument);
  return _id;
}

/** Non-credential settings for any provider (OAuth accounts only allow these). */
export async function setDefaultAccount(accountId: string, admin: EmailAdmin): Promise<void> {
  const collection = await emailCollection<EmailAccountDocument>("email_accounts");
  // Default is scoped to the admin's own accounts (never touches other owners' records).
  await collection.updateMany({ ownerId: admin.id, _id: { $ne: accountId } }, { $set: { isDefault: false } });
  await collection.updateOne({ _id: accountId }, { $set: { isDefault: true, updatedAt: new Date() } });
}

export async function updateAccountDisplay(accountId: string, input: { displayName?: unknown; appendSent?: unknown }): Promise<void> {
  const displayName = typeof input.displayName === "string" ? safeHeaderValue(input.displayName, 120) : undefined;
  const collection = await emailCollection<EmailAccountDocument>("email_accounts");
  await collection.updateOne(
    { _id: accountId },
    { $set: { ...(displayName ? { displayName } : {}), ...(typeof input.appendSent === "boolean" ? { appendSent: input.appendSent } : {}), updatedAt: new Date() } },
  );
}

/** Server-only: decrypted stored passwords, used to re-test an edited configuration. Never returned to clients. */
export function readStoredImapSmtpPasswords(account: EmailAccountDocument): { password: string; smtpPassword?: string } {
  const password = account.credentialsEncrypted ? ((JSON.parse(decryptSecret(account.credentialsEncrypted)) as { password?: string }).password ?? "") : "";
  const smtpEnc = account.smtpServer?.credentialsEncrypted;
  const smtpPassword = smtpEnc ? (JSON.parse(decryptSecret(smtpEnc)) as { password?: string }).password : undefined;
  return { password, ...(smtpPassword ? { smtpPassword } : {}) };
}
