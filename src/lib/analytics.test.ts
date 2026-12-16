import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";

process.env.NEXT_PUBLIC_GOOGLE_ADS_ID = "AW-11107654846";
process.env.NEXT_PUBLIC_GOOGLE_ADS_BOOKING_CONVERSION_LABEL = "ehhbCMXgiM4dEL65xbAp";
process.env.NEXT_PUBLIC_GOOGLE_ADS_WHATSAPP_CONVERSION_LABEL = "vf2MCMjgiM4dEL65xbAp";
const a = await import("./analytics");

type Call = unknown[];
let calls: Call[];
const g = globalThis as Record<string, unknown>;

function installBrowser({ gtag = true } = {}) {
  calls = [];
  const store = new Map<string, string>();
  g.sessionStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
  g.window = gtag ? { gtag: (...args: unknown[]) => calls.push(args) } : {};
}
const conversions = () => calls.filter((c) => c[1] === "conversion").map((c) => (c[2] as { send_to: string }).send_to);
const events = () => calls.map((c) => c[1]);

describe("analytics", () => {
  beforeEach(() => installBrowser());

  it("successful inquiry sends GA4 lead + booking conversion once", () => {
    a.trackBookingInquiry("booking", "BK-123");
    assert.deepEqual(events(), ["trip_inquiry_success", "generate_lead", "conversion"]);
    assert.deepEqual(conversions(), ["AW-11107654846/ehhbCMXgiM4dEL65xbAp"]);
  });

  it("duplicate reference (double submit / re-render) is not counted again", () => {
    a.trackBookingInquiry("tailor_made", "TM-1");
    a.trackBookingInquiry("tailor_made", "TM-1");
    assert.equal(conversions().length, 1);
    assert.equal(events().filter((e) => e === "generate_lead").length, 1);
  });

  it("failed inquiry (no reference) sends no conversion", () => {
    a.trackBookingInquiry("booking", "");
    a.track("trip_inquiry_error", { form: "booking", error_type: "network" });
    assert.deepEqual(conversions(), []);
    assert.ok(!events().includes("generate_lead"));
  });

  it("submit click alone sends no conversion", () => {
    a.track("submit_trip_inquiry", { form: "booking" });
    a.trackBookingStart("tailor_made");
    assert.deepEqual(conversions(), []);
  });

  it("WhatsApp click sends GA4 event + WhatsApp conversion with beacon", () => {
    a.trackWhatsAppClick("float");
    assert.deepEqual(events(), ["whatsapp_click", "conversion"]);
    assert.deepEqual(calls[1][2], { send_to: "AW-11107654846/vf2MCMjgiM4dEL65xbAp", transport_type: "beacon" });
  });

  it("only real WhatsApp contact links count", () => {
    assert.ok(a.isWhatsAppContactLink("https://wa.me/94771234567"));
    assert.ok(a.isWhatsAppContactLink("https://api.whatsapp.com/send?phone=94771234567"));
    assert.ok(!a.isWhatsAppContactLink("https://wa.me/?text=share"));
    assert.ok(!a.isWhatsAppContactLink("https://example.com/wa.me/1"));
  });

  it("consent denied (DNT/GPC: gtag never defined) sends nothing", () => {
    installBrowser({ gtag: false });
    a.trackBookingInquiry("booking", "BK-9");
    a.trackWhatsAppClick("page");
    assert.deepEqual(calls, []);
  });

  it("missing or malformed env disables Ads conversions only", () => {
    const saved = process.env.NEXT_PUBLIC_GOOGLE_ADS_ID;
    process.env.NEXT_PUBLIC_GOOGLE_ADS_ID = "";
    assert.deepEqual(a.googleAdsConfig(), { adsId: null, bookingSendTo: null, whatsappSendTo: null });
    a.trackWhatsAppClick("page");
    assert.deepEqual(events(), ["whatsapp_click"]);
    process.env.NEXT_PUBLIC_GOOGLE_ADS_ID = "AW-x<script>";
    assert.equal(a.googleAdsConfig().adsId, null);
    process.env.NEXT_PUBLIC_GOOGLE_ADS_ID = saved;
  });

  it("is safe during server-side rendering (no window)", () => {
    delete g.window;
    assert.doesNotThrow(() => {
      a.trackBookingInquiry("booking", "BK-SSR");
      a.trackWhatsAppClick("page");
      a.trackTourView("x");
    });
  });
});
