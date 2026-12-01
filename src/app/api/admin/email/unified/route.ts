import { listAccounts } from "@/lib/email/accounts";
import { authorizeAccountForAdmin } from "@/lib/email/account-access";
import { createProviderForAccount } from "@/lib/email/provider-factory";
import { decodeCursor, loadUnifiedPage, MAX_UNIFIED_LIMIT } from "@/lib/email/unified";
import { emailRoute } from "@/lib/email/route-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * GET /api/admin/email/unified?folder=INBOX&limit=25&cursor=...&accountIds=a,b&search=&unreadOnly=1&starredOnly=1&hasAttachment=1
 * Only accounts the admin may read are ever queried; every provider is opened via authorizeAccountForAdmin.
 */
export async function GET(request: Request) {
  return emailRoute(
    request,
    "email:read",
    async (admin) => {
      const url = new URL(request.url);
      const accessible = (await listAccounts(admin)).filter((a) => a.connected);
      const requested = (url.searchParams.get("accountIds") ?? "").split(",").filter(Boolean);
      const accountIds = (requested.length ? accessible.filter((a) => requested.includes(a.id)) : accessible).map((a) => a.id).sort();
      const folder = (url.searchParams.get("folder") ?? "INBOX").slice(0, 200);
      const limit = Math.min(MAX_UNIFIED_LIMIT, Math.max(1, Number(url.searchParams.get("limit") ?? 25) || 25));
      const flag = (key: string) => ["1", "true"].includes(url.searchParams.get(key) ?? "");
      const page = await loadUnifiedPage(
        accountIds,
        async (accountId) => createProviderForAccount(await authorizeAccountForAdmin(accountId, admin, "email:read")),
        { folder, limit, search: url.searchParams.get("search")?.slice(0, 200) || undefined, unreadOnly: flag("unreadOnly"), starredOnly: flag("starredOnly"), hasAttachment: flag("hasAttachment") },
        decodeCursor(url.searchParams.get("cursor"), accountIds),
      );
      const unread = accessible.reduce((sum, a) => sum + (accountIds.includes(a.id) ? a.unreadCount : 0), 0);
      return { ...page, unread, accounts: accountIds };
    },
    { mutate: false, rateLimit: { key: "email-unified", limit: 60, windowMs: 60_000 } },
  );
}
