"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

const BASE = 5000;
const IDLE_MAX = 30_000;
const EDITABLE = 'input:not([type=checkbox]):not([type=radio]):not([type=submit]):not([type=button]):not([type=hidden]), textarea, select, [contenteditable=""], [contenteditable="true"]';

type Win = Window & { __atlasFast?: number[] };

let typedAt = 0;

/**
 * Someone is typing: a re-render now could move things under them, so it waits. A field that is merely focused and
 * empty (a box that focuses itself on load) doesn't count; one holding text, or typed in a moment ago, does.
 */
function editing() {
  if (document.querySelector('[data-editing="true"]')) return true;
  const a = document.activeElement;
  if (!(a instanceof HTMLElement) || !a.matches(EDITABLE)) return false;
  const value = a instanceof HTMLInputElement || a instanceof HTMLTextAreaElement ? a.value : a.isContentEditable ? a.textContent ?? "" : "";
  return value.trim() !== "" || Date.now() - typedAt < 4000;
}

/**
 * Keeps the page current, all of it from the same moment. It asks the server whether anything changed (`/api/changes`)
 * and re-reads the whole page only when it did, so counts, rows and the sidebar never disagree. Never while the person
 * is typing (it waits until they leave the field), not while the tab is hidden, and less often while nothing happens.
 * Every open tab does the same, so two tabs agree. If the server can't be reached it says since when.
 */
export function LiveRefresh({ seen }: { seen: string }) {
  const router = useRouter();
  const last = useRef(seen);
  const pending = useRef(false);
  const [staleSince, setStaleSince] = useState<number | null>(null);
  const [kick, setKick] = useState(0);

  // Each server render says how current it is.
  useEffect(() => { last.current = seen; }, [seen]);

  useEffect(() => {
    let timer = 0;
    let stopped = false;
    let delay = BASE;
    let failures = 0;
    let lastOk = Date.now();
    const base = () => Math.min(BASE, ...((window as Win).__atlasFast ?? []));
    const refresh = () => {
      if (editing()) { pending.current = true; return; }
      pending.current = false;
      router.refresh();
    };
    const check = async () => {
      window.clearTimeout(timer);
      if (stopped || document.hidden) return; // picked up again when the tab is shown
      try {
        const r = await fetch("/api/changes", { cache: "no-store" });
        if (!r.ok) throw new Error(String(r.status));
        const { mark } = (await r.json()) as { mark: string };
        failures = 0;
        lastOk = Date.now();
        setStaleSince(null);
        if (mark !== last.current) {
          last.current = mark;
          delay = base();
          refresh();
        } else {
          if (pending.current) refresh(); // a change held back while they typed
          // Quiet: look less often, unless something short is running on this page.
          delay = base() < BASE ? base() : Math.min(delay * 1.4, IDLE_MAX);
        }
      } catch {
        if (++failures >= 2) setStaleSince(lastOk);
        delay = Math.min(delay * 2, 60_000);
      }
      if (!stopped) timer = window.setTimeout(check, delay);
    };
    const now = () => { delay = base(); void check(); };
    const onVisible = () => { if (!document.hidden) now(); };
    const onBlur = () => window.setTimeout(() => { if (pending.current && !editing()) refresh(); }, 0);
    const onInput = () => { typedAt = Date.now(); };
    timer = window.setTimeout(check, base());
    document.addEventListener("visibilitychange", onVisible);
    document.addEventListener("focusout", onBlur);
    document.addEventListener("input", onInput, true);
    window.addEventListener("atlas:changed", now);
    window.addEventListener("online", now);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
      document.removeEventListener("focusout", onBlur);
      document.removeEventListener("input", onInput, true);
      window.removeEventListener("atlas:changed", now);
      window.removeEventListener("online", now);
    };
  }, [router, kick]);

  if (!staleSince) return null;
  return (
    <div role="status" className="fixed bottom-20 left-1/2 z-40 -translate-x-1/2 rounded-full border border-line bg-panel px-3 py-1.5 text-xs text-muted shadow md:bottom-4">
      Not updated since {new Date(staleSince).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })} ·{" "}
      <button type="button" className="text-accent underline" onClick={() => setKick((k) => k + 1)}>Try now</button>
    </div>
  );
}
