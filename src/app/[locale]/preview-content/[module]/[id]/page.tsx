import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { Markdown } from "@/components/ui/Markdown";
import { PageHero } from "@/components/ui/misc";
import { SERVER_API_URL } from "@/lib/config";
export const dynamic = "force-dynamic";
export const metadata: Metadata = { robots: { index: false, follow: false }, referrer: "no-referrer" };
export default async function PreviewContent({ params, searchParams }: { params: Promise<{ module: string; id: string }>; searchParams: Promise<{ token?: string }> }) {
  const { module, id } = await params;
  const { token } = await searchParams;
  if (!token || token.length > 2000 || !/^[a-f0-9]{24}$/i.test(id) || !["tours", "destinations", "excursions", "vehicles", "blog", "pages", "faqs", "reviews"].includes(module)) notFound();
  const response = await fetch(`${SERVER_API_URL}/cms-preview/${module}/${id}?token=${encodeURIComponent(token)}`, { cache: "no-store" });
  if (!response.ok) notFound();
  const { data } = await response.json();
  return <><div className="bg-gold-500 p-3 text-center text-sm text-forest-950">Draft preview - visible only with this temporary link</div><PageHero title={data.title || data.name || data.question || data.guestName} subtitle={data.shortDescription || data.subtitle} image={data.heroMedia || data.coverImage || data.heroImage || data.images?.[0]} /><div className="container-page max-w-4xl space-y-8 py-12"><Markdown content={data.description || data.content || data.answer || data.review} />{data.itinerary?.map((day: { title: string; day: number; description: string; activities?: string[] }) => <section key={day.day}><h2 className="text-2xl">Day {day.day}: {day.title}</h2><Markdown content={day.description} /><ul>{day.activities?.map(item => <li key={item}>{item}</li>)}</ul></section>)}</div></>;
}
