import Script from "next/script";
import { GA_MEASUREMENT_ID, googleAdsConfig } from "@/lib/analytics";

const ID_PATTERN = /^G-[A-Z0-9]{4,20}$/;

/**
 * Loads GA4 (gtag.js) plus the Google Ads destination when NEXT_PUBLIC_GA_MEASUREMENT_ID is set. Skipped for visitors who send
 * Do Not Track or Global Privacy Control. Page views follow client-side navigation through GA4's
 * enhanced measurement (history changes), so no per-route code is needed.
 */
export function GoogleAnalytics() {
  if (!ID_PATTERN.test(GA_MEASUREMENT_ID)) return null;
  const { adsId } = googleAdsConfig();
  // Google Ads is a second destination on the same gtag.js – the script is loaded once.
  const adsConfig = adsId ? `gtag("config", "${adsId}");` : "";
  const init = `
(function(){
  var n = navigator;
  if (n.doNotTrack === "1" || n.globalPrivacyControl) return;
  window.dataLayer = window.dataLayer || [];
  window.gtag = function(){ dataLayer.push(arguments); };
  gtag("js", new Date());
  gtag("config", "${GA_MEASUREMENT_ID}");
  ${adsConfig}
  var s = document.createElement("script");
  s.async = true;
  s.src = "https://www.googletagmanager.com/gtag/js?id=${GA_MEASUREMENT_ID}";
  document.head.appendChild(s);
})();`;
  return <Script id="ga4-init" strategy="afterInteractive" dangerouslySetInnerHTML={{ __html: init }} />;
}
