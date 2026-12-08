"use client";

import { useRouter } from "next/navigation";
import type { ReactNode } from "react";

/**
 * A row or button that opens Ask Atlas, first going to the page whose conversation should show. With `text`, the message
 * box is started with it; the person reads it, changes it if they like, and sends it themselves.
 */
export function OpenAsk({ href, text, className, children }: { href?: string; text?: string; className?: string; children: ReactNode }) {
  const router = useRouter();
  return <button type="button" className={className} onClick={() => { if (href) router.push(href); window.dispatchEvent(new CustomEvent("atlas:ask", { detail: text ? { text } : undefined })); }}>{children}</button>;
}
