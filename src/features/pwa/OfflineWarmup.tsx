"use client";

import { usePathname } from "next/navigation";
import { useEffect } from "react";
import { reportUnlessChunkLoad } from "@/lib/chunk-load";
import { whenOnline } from "./when-online";

/** Keeps the offline card and Wallet ready from the signed-in customer pages (P5-02); its code loads after the page. */
export function OfflineWarmup(): null {
  const pathname = usePathname();
  useEffect(() => {
    let cancel: (() => void) | undefined;
    // A moment after the page settles, so it never competes with it; a quick tap onwards starts over.
    const timer = setTimeout(() => {
      cancel = whenOnline(() => {
        import("./warm-up").then((m) => m.warmOffline(pathname)).catch(reportUnlessChunkLoad);
      });
    }, 1_500);
    return () => {
      clearTimeout(timer);
      cancel?.();
    };
  }, [pathname]);
  return null;
}
