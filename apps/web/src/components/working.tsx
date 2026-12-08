"use client";

import { Check, ChevronRight, Loader2, TriangleAlert } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { cn } from "./ui";

export type Step = { text: string; at: string; tone?: "ok" | "warn" | "err" };

function span(steps: Step[]) {
  if (steps.length < 2) return null;
  const s = Math.max(1, Math.round((Date.parse(steps.at(-1)!.at) - Date.parse(steps[0].at)) / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

/**
 * What Atlas is doing, or did, as a line you can open: "Working… ▾" with the live steps while it runs, then "Worked for 12s ▸".
 * Only steps Atlas really recorded are listed; nothing is made up to look busy.
 */
export function Steps({ steps, live, title, className, openWhileLive = true, more }: {
  steps: Step[]; live: boolean; title?: ReactNode; className?: string;
  /** Open by itself while it works (the chat). The project page keeps it folded: the title already says what is happening. */
  openWhileLive?: boolean;
  /** Shown under the steps when opened: the full log, with raw searches. */
  more?: ReactNode;
}) {
  const [open, setOpen] = useState(live && openWhileLive);
  useEffect(() => { setOpen(live && openWhileLive); }, [live, openWhileLive]); // open while it works, folded once it is done
  if (!steps.length && !live && !more) return title ? <div className={cn("text-xs text-muted", className)}>{title}</div> : null;
  const last = steps.at(-1);
  const took = span(steps);
  const label = title ?? (live ? <>Working…{last && <span className="text-muted"> {last.text}</span>}</> : `Worked${took ? ` for ${took}` : ""}`);
  return (
    <details open={open} onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)} className={cn("group text-xs", className)}>
      <summary className="flex cursor-pointer list-none items-center gap-1.5 text-muted hover:text-fg [&::-webkit-details-marker]:hidden">
        {live ? <Loader2 size={12} className="shrink-0 animate-spin" /> : null}
        <span className={cn("min-w-0", !title && "truncate")}>{label}</span>
        <ChevronRight size={12} className="shrink-0 transition-transform group-open:rotate-90" />
      </summary>
      <ol className="mt-1.5 ml-1.5 space-y-1 border-l border-line pl-3">
        {steps.map((s, i) => {
          const running = live && i === steps.length - 1;
          return (
            <li key={`${s.at}-${i}`} className={cn("flex items-start gap-1.5", s.tone === "err" ? "text-err" : s.tone === "warn" ? "text-warn" : "text-muted")}>
              {running ? <Loader2 size={12} className="mt-0.5 shrink-0 animate-spin" />
                : s.tone === "err" || s.tone === "warn" ? <TriangleAlert size={12} className="mt-0.5 shrink-0" />
                : <Check size={12} className="mt-0.5 shrink-0 text-ok" />}
              <span className="min-w-0 break-words">{s.text}</span>
              <span className="ml-auto shrink-0 pl-2 tabular-nums opacity-70">{new Date(s.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" })}</span>
            </li>
          );
        })}
        {live && !steps.length && <li className="flex items-center gap-1.5 text-muted"><Loader2 size={12} className="animate-spin" /> Starting</li>}
      </ol>
      {more}
    </details>
  );
}
