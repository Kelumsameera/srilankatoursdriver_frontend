import { BadgeCheck, ShieldCheck } from "lucide-react";
import { CmsImage } from "@/components/ui/CmsImage";
import type { SiteSettings } from "@/types/cms";

/** Company registration certificate (Admin → Company Registration; position via Admin → Homepage). */
export function RegistrationSection({ registration }: { registration: NonNullable<SiteSettings["registration"]> }) {
  const { enabled, title, text, registrationNumber, certificate } = registration;
  if (!enabled || (!certificate?.url && !text && !title)) return null;
  const paragraphs = (text ?? "").split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  return (
    <section className="bg-surface py-12 sm:py-16" aria-labelledby="registration-heading" data-testid="registration-section">
      <div className="container-page">
        <div className="mx-auto grid max-w-5xl items-center gap-8 rounded-3xl border border-sand-200 bg-sand-50/60 p-5 shadow-card sm:p-8 md:grid-cols-[minmax(0,300px)_minmax(0,1fr)] md:gap-12 md:p-10">
          {certificate?.url && (
            <a
              href={certificate.url}
              target="_blank"
              rel="noopener noreferrer"
              title="View full certificate"
              className="group relative mx-auto block w-full max-w-[260px] md:max-w-[300px]"
            >
              <span className="absolute -inset-2 rounded-2xl bg-linear-to-br from-gold-500/40 via-transparent to-forest-600/40 blur-sm transition-opacity group-hover:opacity-100 opacity-60" aria-hidden />
              <span className="relative block overflow-hidden rounded-xl border border-sand-200 bg-white p-1.5 shadow-card transition-transform duration-300 motion-safe:group-hover:-translate-y-1">
                <CmsImage
                  media={certificate}
                  alt={certificate.alt || title || "Company registration certificate"}
                  sizes="300px"
                  wrapperClassName="aspect-[1/1.414] w-full bg-transparent"
                  className="object-contain!"
                />
              </span>
              <span className="mt-3 block text-center text-xs text-muted group-hover:text-heading">Tap to view full certificate</span>
            </a>
          )}
          <div className={certificate?.url ? "" : "md:col-span-2 text-center"}>
            <p className="eyebrow mb-3 inline-flex items-center gap-2">
              <ShieldCheck className="h-4 w-4" aria-hidden />
              Government registered
            </p>
            {title && (
              <h2 id="registration-heading" className="text-2xl leading-tight text-heading sm:text-3xl">
                {title}
              </h2>
            )}
            {registrationNumber && (
              <p className="mt-4 inline-flex items-center gap-2 rounded-full border border-gold-500/50 bg-gold-500/10 px-4 py-1.5 text-sm font-semibold text-heading">
                <BadgeCheck className="h-4 w-4 text-gold-500" aria-hidden />
                Reg. No: <span className="font-mono tracking-wide">{registrationNumber}</span>
              </p>
            )}
            {paragraphs.length > 0 && (
              <div className="mt-5 space-y-3 text-[0.95rem] leading-relaxed text-muted">
                {paragraphs.map((p, i) => (
                  <p key={i} className={i === paragraphs.length - 1 && paragraphs.length > 1 ? "font-medium text-heading" : undefined}>
                    {p}
                  </p>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
