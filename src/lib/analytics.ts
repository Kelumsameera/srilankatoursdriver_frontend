/**
 * Conversion events for GA4 (gtag.js, loaded by <GoogleAnalytics /> when NEXT_PUBLIC_GA_MEASUREMENT_ID
 * is set) or a tag manager that created `window.dataLayer`. Nothing is sent when neither is present.
 *
 * Privacy: parameters are limited to the keys below – never names, e-mails, phone numbers or notes.
 */
export type AnalyticsEvent =
  | "view_tour"
  | "view_vehicle"
  | "start_trip_inquiry"
  | "submit_trip_inquiry"
  | "trip_inquiry_success"
  | "trip_inquiry_error"
  | "contact_success"
  | "generate_lead"
  | "whatsapp_click"
  | "phone_click";

export interface AnalyticsParams {
  /** Content slug, e.g. "05-days-down-south". */
  item_id?: string;
  /** Which form: "tailor_made" | "booking" | "contact". */
  form?: string;
  /** Tailor-made step number (1-based). */
  step?: number;
  /** Failure category: "fields" | "rate_limited" | "network" | "generic". */
  error_type?: string;
  /** Where a link was clicked: page section type, "float", "footer" … */
  location?: string;
}

/** GA4 measurement ID, e.g. "G-ABC123XYZ". Empty disables GA4. */
export const GA_MEASUREMENT_ID = (process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID ?? "").trim();

type GtagWindow = Window & { dataLayer?: unknown[]; gtag?: (...args: unknown[]) => void };

/** Successful enquiries are GA4's recommended `generate_lead` key event, so Google Ads can import them. */
const LEAD_EVENTS: ReadonlySet<AnalyticsEvent> = new Set(["trip_inquiry_success", "contact_success"]);

export function track(event: AnalyticsEvent, params: AnalyticsParams = {}) {
  if (typeof window === "undefined") return;
  const w = window as GtagWindow;
  const send = (name: AnalyticsEvent, p: AnalyticsParams) => {
    if (typeof w.gtag === "function") w.gtag("event", name, p);
    else if (Array.isArray(w.dataLayer)) w.dataLayer.push({ event: name, ...p });
  };
  send(event, params);
  if (LEAD_EVENTS.has(event)) send("generate_lead", { form: params.form });
}
