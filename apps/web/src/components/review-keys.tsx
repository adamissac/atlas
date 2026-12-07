"use client";
import { useRouter } from "next/navigation";
import { useEffect } from "react";

/**
 * Keys for the review queue, one email at a time: j / k next and previous, a approves the version on screen (it presses
 * that version's own Approve button, so what's approved is exactly what's shown), e opens the edit box. No key sends,
 * and nothing approves more than the one email in view.
 */
export function ReviewKeys({ ids, selected, base }: { ids: string[]; selected?: string; base: string }) {
  const router = useRouter();
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
      const t = ev.target as HTMLElement | null;
      if (t && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName))) return;
      if (document.querySelector("dialog[open]")) return;
      const i = selected ? ids.indexOf(selected) : -1;
      const go = (j: number) => { if (ids[j]) router.push(`${base}&draft=${ids[j]}`); };
      if (ev.key === "j") { ev.preventDefault(); go(i < 0 ? 0 : Math.min(ids.length - 1, i + 1)); }
      else if (ev.key === "k") { ev.preventDefault(); go(Math.max(0, i - 1)); }
      else if (ev.key === "a") {
        const b = document.querySelector<HTMLButtonElement>('[data-shortcut="approve"] button:not([disabled])');
        if (b) { ev.preventDefault(); b.click(); }
      } else if (ev.key === "e") {
        const d = document.querySelector<HTMLDetailsElement>('details[data-shortcut="edit"]');
        if (d) { ev.preventDefault(); d.open = true; d.querySelector<HTMLTextAreaElement>("textarea")?.focus(); }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ids, selected, base, router]);
  return <p className="mt-3 hidden text-xs text-muted lg:block">Keys: <kbd>j</kbd>/<kbd>k</kbd> next and previous · <kbd>a</kbd> approve this version · <kbd>e</kbd> edit. Sending is always a separate click.</p>;
}
