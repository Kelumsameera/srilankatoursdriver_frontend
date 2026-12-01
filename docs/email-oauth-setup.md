# Email Workspace — OAuth and access setup

## Microsoft (Outlook.com, Hotmail, Live, Microsoft 365)

Microsoft no longer accepts passwords or app passwords for third-party IMAP/SMTP on Outlook.com, and
Exchange Online has retired basic authentication. The workspace therefore connects Microsoft mailboxes
only through **Microsoft Graph with OAuth 2.0 (authorization code + PKCE)**.

1. Microsoft Entra admin center → **App registrations → New registration**.
   - Supported account types: *Accounts in any organizational directory and personal Microsoft accounts*
     (use `MICROSOFT_TENANT_ID=common`). For a single company tenant only, choose single tenant and set
     `MICROSOFT_TENANT_ID` to the tenant GUID.
   - Redirect URI (platform **Web**):
     `https://www.srilankabesttourdriverandguide.com/api/admin/email/oauth/microsoft/callback`
     Add `http://localhost:3000/api/admin/email/oauth/microsoft/callback` for local development.
2. **Certificates & secrets → New client secret**. Store the value as `MICROSOFT_CLIENT_SECRET`
   (server-only; Vercel → Project → Environment Variables). Note its expiry date.
3. **API permissions → Microsoft Graph → Delegated**: `openid`, `email`, `profile`, `offline_access`,
   `User.Read`, `Mail.ReadWrite`, `Mail.Send`.
   - Personal accounts consent themselves at sign-in.
   - Work/school tenants may require **Grant admin consent** by a tenant administrator.
4. Set `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET`, `MICROSOFT_TENANT_ID`, `MICROSOFT_REDIRECT_URI`.

Tokens: access + refresh tokens are AES-256-GCM encrypted in MongoDB. Refresh tokens rotate on every
refresh; a revoked/expired grant flags the account **needs reauthentication**. Disconnecting deletes the
stored tokens (Microsoft has no per-token revocation endpoint); users can also remove app access at
https://account.live.com/consent/Manage (personal) or https://myapps.microsoft.com (work/school).

Live verification status: **not verified** — requires a real app registration.

## Google (Gmail, Google Workspace)

Google Cloud Console → APIs & Services:

1. **Enable** the Gmail API.
2. **OAuth consent screen**: user type External (or Internal for a Workspace-only org); app domain /
   authorized domain `srilankabesttourdriverandguide.com`; add scopes
   `https://www.googleapis.com/auth/gmail.modify`, `https://www.googleapis.com/auth/gmail.send`,
   `https://www.googleapis.com/auth/userinfo.email` (exactly what `src/lib/email/oauth.ts` requests).
3. **Credentials → OAuth client ID (Web application)**:
   - Authorized redirect URI (exact): `https://www.srilankabesttourdriverandguide.com/api/admin/email/oauth/google/callback`
   - Local development (optional): `http://localhost:3000/api/admin/email/oauth/google/callback`
4. Set server-only env vars `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` (the exact URI
   above). The redirect is validated against the callback path at startup.
Any verified Gmail/Workspace address can now be connected (no fixed address). Apps in *Testing* mode
only allow listed test users; publishing with restricted Gmail scopes requires Google verification.

## Account access policy

- Every account route authorizes: admin session → RBAC permission → account ownership → workspace.
- New accounts are owned by the connecting admin (and their workspace). Wildcard permissions never cross workspaces.
- Non-owners need `*` or `email:*` in the same workspace. Read-only admins only see their own accounts.
- Legacy accounts (no owner) are visible only to `*`/`email:*` admins or those listed in
  `EMAIL_LEGACY_ACCOUNT_USER_IDS` / `EMAIL_LEGACY_ACCOUNT_EMAILS`. A full-authority admin can claim one
  (`claimLegacyAccount`) to set ownership explicitly.
- One record per provider mailbox; connecting a mailbox owned by another admin is refused (409).

## Scheduled synchronization

`GET /api/admin/email/internal/sync` with `Authorization: Bearer <EMAIL_SYNC_CRON_SECRET or CRON_SECRET>`
syncs up to 5 least-recently-synced accounts per run. The trusted context is created only from that
server-side secret, never from cookies or request data. Each run stops starting new accounts after ~35 s
(`maxDuration` 60 s), skips accounts that need re-authentication or are in backoff, and holds a
per-account Mongo lock, so overlapping invocations cannot sync the same mailbox twice.

Scheduling (per Vercel docs, checked 2026-12-01):

- **Hobby**: cron jobs may run **at most once per day**, invoked anywhere within the scheduled hour.
  `vercel.json` therefore ships one daily job (`0 3 * * *`). Vercel sends `Authorization: Bearer $CRON_SECRET`
  automatically when `CRON_SECRET` (≥ 32 random chars) is set in the project env. Without it the route returns 503.
- **More frequent sync on Hobby** requires an external scheduler (e.g. GitHub Actions `schedule`, cron-job.org)
  calling `GET https://www.srilankabesttourdriverandguide.com/api/admin/email/internal/sync` with the same
  Bearer header. Start no more often than every 30 minutes and watch Fluid Active CPU before tightening.
- **Pro**: per-minute schedules are allowed; still prefer ≥ 15 minutes for mailbox polling.
- Users can always sync on demand with **Refresh**. The browser auto-refreshes a single-account list every
  5 minutes only while the tab is visible and never auto-refreshes the unified (all accounts) view.

## Transport security

- IMAP: port 993, implicit TLS only (IMAP STARTTLS is not supported).
- SMTP: 465 implicit TLS, or 587 with mandatory STARTTLS (`requireTLS`). Certificate verification is always on.
- Each connection resolves DNS once, rejects the host if **any** answer is private/reserved (loopback,
  RFC1918, link-local/metadata, CGNAT, IPv4-mapped IPv6, …), and connects the socket to the pinned IP
  while TLS verifies the original hostname via SNI/servername. Neither ImapFlow nor Nodemailer performs a
  second DNS lookup for an IP-literal host.

## Unified inbox: no message metadata index (decision)

The unified view pages each connected account directly at the provider and merges the results
(k-way merge, per-account offsets in an opaque cursor, composite `accountId:messageId` keys).
A MongoDB message metadata index was **not** introduced because the measured behaviour meets the
requirements without one (`src/lib/email/unified.test.ts`):

- 12 simulated accounts × 20,000 messages (240k): 40 consecutive pages, ≤ 1 provider request per
  account per page, per-request limit capped at 50, no duplicates, chronological order preserved
  across page boundaries, ~1 s total in-process.
- Full walk over 2,981 messages in 3 mailboxes returns every message exactly once; equal
  timestamps are ordered deterministically.
- A failing mailbox is reported in `failures` and keeps its offset; the others still load.
- Unread counts come from each account's synced `unreadCount`.

Known limitations of direct-provider pagination:

- Deep pages cost more at the provider: IMAP runs `SEARCH` over the folder each page (UIDs only)
  and Gmail walks `messages.list` page tokens up to the offset.
- Each page opens live provider connections (serverless CPU); fan-out is capped at 12 accounts with
  concurrency 4, and the unified view never auto-refreshes.
- Cross-account search is delegated to each provider's own search semantics.

Revisit an index only if production metrics show slow deep paging or excessive provider load.

## Folder operations

| Operation | IMAP / Titan | Gmail | Microsoft Graph |
|---|---|---|---|
| System folder mapping | RFC 6154 SPECIAL-USE, else exact leaf name | Label ids (`INBOX`, `SENT`, …) | Well-known folder names |
| Create / rename / delete | Custom folders only | User labels (`Label_*`) only | Custom folders only |
| Move, archive, spam, restore | Yes | Yes (label changes) | Yes |
| Copy | **Not supported** (not part of the provider interface) | **Not supported** | **Not supported** |

System folders and unknown ids are refused (400 / 404) before any provider call; deletion requires
confirmation in the UI. Folder and label names are trimmed, limited to 120 characters and may not
contain control characters, `/` or `\` — so **nested Gmail labels (`Parent/Child`) cannot be created
or renamed into** from this workspace (existing nested labels are still listed and usable as move targets).
