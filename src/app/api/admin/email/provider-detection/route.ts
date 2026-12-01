import { emailRoute } from "@/lib/email/route-helpers";
import { detectProvider } from "@/lib/email/provider-detection";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const email = url.searchParams.get("email") ?? "";
  return emailRoute(request, "email:read", async () => detectProvider(email), { mutate: false });
}
