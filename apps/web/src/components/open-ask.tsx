"use client";

import { useRouter } from "next/navigation";
import type { ReactNode } from "react";

/** A row or button that opens Ask Atlas, first going to the page whose conversation should show. */
export function OpenAsk({ href, className, children }: { href?: string; className?: string; children: ReactNode }) {
  const router = useRouter();
  return <button type="button" className={className} onClick={() => { if (href) router.push(href); window.dispatchEvent(new Event("atlas:ask")); }}>{children}</button>;
}
