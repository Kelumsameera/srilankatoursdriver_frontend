import { createProviderForAccount } from "@/lib/email/provider-factory";
import { emailAccountRoute } from "@/lib/email/route-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ accountId: string }> }) {
  const { accountId } = await context.params;
  return emailAccountRoute(request, "email:read", accountId, async (access) => {
    const url = new URL(request.url);
    const provider = await createProviderForAccount(access);
    try {
      return await provider.listMessages({
        folder: url.searchParams.get("folder") ?? "INBOX",
        offset: numberParam(url, "offset", 0),
        limit: numberParam(url, "limit", 25),
        search: url.searchParams.get("search") ?? undefined,
        since: url.searchParams.get("since") ?? undefined,
        before: url.searchParams.get("before") ?? undefined,
        unreadOnly: boolParam(url, "unreadOnly"),
        starredOnly: boolParam(url, "starredOnly"),
        hasAttachment: boolParam(url, "hasAttachment"),
        from: url.searchParams.get("from") ?? undefined,
        to: url.searchParams.get("to") ?? undefined,
        subject: url.searchParams.get("subject") ?? undefined,
      });
    } finally {
      await provider.close();
    }
  }, { mutate: false });
}

function numberParam(url: URL, key: string, fallback: number) {
  const value = Number(url.searchParams.get(key) ?? fallback);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

function boolParam(url: URL, key: string) {
  const value = url.searchParams.get(key);
  return value === "true" || value === "1";
}
