"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/** How often an open share view reloads its data. */
export const SHARE_REFRESH_MS = 60_000;

// Keeps a shared board current (a TV on the office wall): reloads the server
// data every minute while the tab is visible, and at once when it becomes
// visible again. A link that was turned off then shows the not-found page.
export default function ShareAutoRefresh() {
  const router = useRouter();
  useEffect(() => {
    const tick = () => {
      if (document.visibilityState === "visible") router.refresh();
    };
    const timer = window.setInterval(tick, SHARE_REFRESH_MS);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [router]);
  return null;
}
