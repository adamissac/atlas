"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** Re-reads the page from the server while something short is still in progress (e.g. Atlas reading a new request). */
export function AutoRefresh({ every }: { every: number }) {
  const router = useRouter();
  useEffect(() => {
    const t = window.setInterval(() => { if (!document.hidden) router.refresh(); }, every);
    return () => window.clearInterval(t);
  }, [router, every]);
  return null;
}
