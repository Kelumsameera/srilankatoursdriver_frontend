import { authorizeAccountForInternalJob, createTrustedSyncContext } from "@/lib/email/account-access";
import { jsonError, noStoreHeaders } from "@/lib/email/auth";
import { emailCollection } from "@/lib/email/mongo";
import { syncAccount } from "@/lib/email/sync";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_ACCOUNTS_PER_RUN = 5;
/** Stop starting new account syncs after this much wall time so a run never hits maxDuration. */
const RUN_BUDGET_MS = 35_000;

/**
 * Scheduled synchronization (e.g. Vercel Cron). Trusted ONLY via the server-side
 * EMAIL_SYNC_CRON_SECRET / CRON_SECRET bearer token — never via cookies or request data.
 * Bounded: syncs the least-recently-synced connected accounts, a few per run.
 */
export async function GET(request: Request) {
  try {
    const context = createTrustedSyncContext(request);
    const accounts = await emailCollection<{ _id: string; status: string; lastSyncAt?: Date; needsReauthentication?: boolean; nextSyncAttemptAt?: Date }>("email_accounts");
    const now = new Date();
    const due = await accounts.find({ status: { $in: ["connected", "error"] }, needsReauthentication: { $ne: true }, $or: [{ nextSyncAttemptAt: { $exists: false } }, { nextSyncAttemptAt: { $lte: now } }] }, { projection: { _id: 1 } }).sort({ lastSyncAt: 1 }).limit(MAX_ACCOUNTS_PER_RUN).toArray();
    const results: { accountId: string; ok: boolean }[] = [];
    const started = Date.now();
    for (const { _id } of due) {
      if (Date.now() - started > RUN_BUDGET_MS) break;
      const access = await authorizeAccountForInternalJob(_id, context);
      const result = await syncAccount(access, { respectBackoff: true });
      results.push({ accountId: _id, ok: result.ok });
    }
    return Response.json({ success: true, data: { synced: results } }, { headers: noStoreHeaders() });
  } catch (error) {
    return jsonError(error);
  }
}
