import { CmsImage } from "@/components/ui/CmsImage";
import type { SiteSettings } from "@/types/cms";

/** Company registration certificate at the bottom of the homepage (Admin → Company Registration). */
export function RegistrationSection({ registration }: { registration: NonNullable<SiteSettings["registration"]> }) {
  const { enabled, title, text, registrationNumber, certificate } = registration;
  if (!enabled || (!certificate?.url && !text && !title)) return null;
  return (
    <section className="bg-surface py-10 sm:py-16" aria-labelledby="registration-heading" data-testid="registration-section">
      <div className="container-page grid items-center gap-8 md:grid-cols-[minmax(0,460px)_minmax(0,1fr)] md:gap-12">
        {certificate?.url && (
          <a href={certificate.url} target="_blank" rel="noopener noreferrer" className="mx-auto block w-full max-w-[460px] overflow-hidden rounded-2xl border border-sand-200 bg-white p-2 shadow-card">
            <CmsImage
              media={certificate}
              alt={certificate.alt || title || "Company registration certificate"}
              sizes="(min-width: 768px) 460px, 100vw"
              wrapperClassName="aspect-[1/1.414] w-full bg-transparent"
              className="object-contain!"
            />
          </a>
        )}
        <div className={certificate?.url ? "" : "md:col-span-2 text-center"}>
          {title && <h2 id="registration-heading" className="text-2xl text-heading sm:text-3xl">{title}</h2>}
          {registrationNumber && <p className="mt-3 font-mono text-sm font-semibold text-brand">{registrationNumber}</p>}
          {text && <p className="mt-4 whitespace-pre-line text-muted">{text}</p>}
        </div>
      </div>
    </section>
  );
}
