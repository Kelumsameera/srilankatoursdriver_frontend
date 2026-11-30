"use client";
import { useEffect } from "react";
/** Guard links, browser history and tab close while a form has unsaved edits. */
export function useUnsavedChanges(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return;
    const message = "You have unsaved changes. Leave this page and discard them?";
    const unload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    const click = (event: MouseEvent) => {
      const link = (event.target as Element)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!link || link.target === "_blank" || link.download || event.metaKey || event.ctrlKey || event.shiftKey || link.href === location.href || link.getAttribute("href")?.startsWith("#")) return;
      if (!window.confirm(message)) { event.preventDefault(); event.stopImmediatePropagation(); }
    };
    let reverting = false;
    const pop = (event: PopStateEvent) => { if (reverting) { reverting = false; return; } if (!window.confirm(message)) { event.stopImmediatePropagation(); reverting = true; history.go(1); } };
    window.addEventListener("beforeunload", unload); document.addEventListener("click", click, true); window.addEventListener("popstate", pop, true);
    return () => { window.removeEventListener("beforeunload", unload); document.removeEventListener("click", click, true); window.removeEventListener("popstate", pop, true); };
  }, [dirty]);
}
