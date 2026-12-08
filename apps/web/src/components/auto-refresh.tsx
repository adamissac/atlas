"use client";

import { useEffect } from "react";

type Win = Window & { __atlasFast?: number[] };

/**
 * Something short is in progress on this page (Atlas reading a request, rewriting an email, checking mail): the page's
 * LiveRefresh looks for changes every `every` ms instead of its usual pace. The page is still re-read only when
 * something actually changed.
 */
export function AutoRefresh({ every }: { every: number }) {
  useEffect(() => {
    const w = window as Win;
    w.__atlasFast = [...(w.__atlasFast ?? []), every];
    window.dispatchEvent(new Event("atlas:changed"));
    return () => {
      const i = w.__atlasFast?.indexOf(every) ?? -1;
      if (i >= 0) w.__atlasFast!.splice(i, 1);
    };
  }, [every]);
  return null;
}
