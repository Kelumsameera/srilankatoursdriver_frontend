/**
 * Conversion events for GA4 and Google Ads, both sent through the one gtag.js loaded by
 * <GoogleAnalytics /> (or a tag manager's `window.dataLayer` for GA4 events). Nothing is sent when
 * neither is present – e.g. the visitor sent Do Not Track / Global Privacy Control.
 *
 * Privacy: parameters are limited to the keys below – never names, e-mails, phone numbers or notes.
 * No conversion values are sent and enhanced conversions are not enabled.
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

const ADS_ID_PATTERN = /^AW-\d{6,15}$/;
const LABEL_PATTERN = /^[A-Za-z0-9_-]{6,40}$/;

/** Google Ads ID and conversion labels; any that are missing or malformed are disabled (null). */
export function googleAdsConfig() {
  const id = (process.env.NEXT_PUBLIC_GOOGLE_ADS_ID ?? "").trim();
  const booking = (process.env.NEXT_PUBLIC_GOOGLE_ADS_BOOKING_CONVERSION_LABEL ?? "").trim();
  const whatsapp = (process.env.NEXT_PUBLIC_GOOGLE_ADS_WHATSAPP_CONVERSION_LABEL ?? "").trim();
  const adsId = ADS_ID_PATTERN.test(id) ? id : null;
  const sendTo = (label: string) => (adsId && LABEL_PATTERN.test(label) ? `${adsId}/${label}` : null);
  return { adsId, bookingSendTo: sendTo(booking), whatsappSendTo: sendTo(whatsapp) };
}

type GtagWindow = Window & { dataLayer?: unknown[]; gtag?: (...args: unknown[]) => void };

function browserWindow(): GtagWindow | null {
  return typeof window === "undefined" ? null : (window as GtagWindow);
}

/** Successful contact messages are GA4's recommended `generate_lead` key event. */
const LEAD_EVENTS: ReadonlySet<AnalyticsEvent> = new Set(["trip_inquiry_success", "contact_success"]);

export function track(event: AnalyticsEvent, params: AnalyticsParams = {}) {
  const w = browserWindow();
  if (!w) return;
  const send = (name: AnalyticsEvent, p: AnalyticsParams) => {
    if (typeof w.gtag === "function") w.gtag("event", name, p);
    else if (Array.isArray(w.dataLayer)) w.dataLayer.push({ event: name, ...p });
  };
  send(event, params);
  if (LEAD_EVENTS.has(event)) send("generate_lead", { form: params.form });
}

/** Google Ads conversions only go through gtag (no gtag = no consent to load it = nothing sent). */
function adsConversion(sendTo: string | null, extra: Record<string, unknown> = {}) {
  const w = browserWindow();
  if (!w || !sendTo || typeof w.gtag !== "function") return;
  w.gtag("event", "conversion", { send_to: sendTo, ...extra });
}

const REPORTED_KEY = "sltd:reported-inquiries";

/** Opaque inquiry references already reported in this browser tab session. */
function alreadyReported(reference: string): boolean {
  try {
    const list: string[] = JSON.parse(sessionStorage.getItem(REPORTED_KEY) ?? "[]");
    if (list.includes(reference)) return true;
    sessionStorage.setItem(REPORTED_KEY, JSON.stringify([...list, reference].slice(-20)));
    return false;
  } catch {
    return false;
  }
}

/**
 * Call only after the backend confirmed the inquiry was saved and returned its reference.
 * Sends GA4 trip_inquiry_success + generate_lead and the Google Ads booking-inquiry conversion,
 * once per reference. An inquiry is a lead, not a confirmed booking.
 */
export function trackBookingInquiry(form: "booking" | "tailor_made", reference: string) {
  if (!browserWindow() || !reference || alreadyReported(reference)) return;
  track("trip_inquiry_success", { form });
  adsConversion(googleAdsConfig().bookingSendTo);
}

/** An intentional click on a WhatsApp contact link. Never blocks navigation (beacon transport). */
export function trackWhatsAppClick(location: string) {
  track("whatsapp_click", { location });
  adsConversion(googleAdsConfig().whatsappSendTo, { transport_type: "beacon" });
}

export function trackTourView(slug: string) {
  track("view_tour", { item_id: slug });
}

export function trackBookingStart(form: "booking" | "tailor_made") {
  track("start_trip_inquiry", { form });
}

/** wa.me/<number> or api.whatsapp.com/send?phone=<number> – not number-less share links. */
export function isWhatsAppContactLink(href: string): boolean {
  return /^https:\/\/wa\.me\/\d/i.test(href) || /^https:\/\/api\.whatsapp\.com\/send\/?\?(.*&)?phone=\d/i.test(href);
}
