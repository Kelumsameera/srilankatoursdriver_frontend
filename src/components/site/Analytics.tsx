"use client";

import { useEffect } from "react";
import { isWhatsAppContactLink, track, trackWhatsAppClick, type AnalyticsEvent } from "@/lib/analytics";

/** Fires a page-view style event once when a detail page mounts (e.g. view_tour). */
export function TrackView({ event, itemId }: { event: Extract<AnalyticsEvent, "view_tour" | "view_vehicle">; itemId: string }) {
  useEffect(() => {
    track(event, { item_id: itemId });
  }, [event, itemId]);
  return null;
}

/**
 * One delegated listener for every WhatsApp and phone (tel:) link on the site (CMS buttons, floating
 * button, footer …), so each click is counted exactly once without wiring every link.
 */
export function LinkClickTracker() {
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      const link = (e.target as Element | null)?.closest?.("a[href]");
      const href = link?.getAttribute("href") ?? "";
      const isWhatsApp = isWhatsAppContactLink(href);
      const isPhone = /^tel:/i.test(href);
      if (!isWhatsApp && !isPhone) return;
      const location =
        link?.closest("[data-section]")?.getAttribute("data-section") ??
        (link?.closest("footer") ? "footer" : link?.closest("header") ? "header" : link?.getAttribute("data-testid") === "whatsapp-float" ? "float" : "page");
      if (isWhatsApp) trackWhatsAppClick(location);
      else track("phone_click", { location });
    };
    document.addEventListener("click", onClick, { capture: true });
    return () => document.removeEventListener("click", onClick, { capture: true });
  }, []);
  return null;
}
