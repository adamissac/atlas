"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { cn, Dot, Empty } from "./ui";

export type FeedEvent = { id: string; type: string; severity: string; message: string; created_at: string; project_id: string | null; project_title: string | null };

/** Live activity via Server-Sent Events from /api/events (backed by the agent_events table). */
export function LiveFeed({ initial, projectId, compact, showDebug = false, max = 60 }: { initial: FeedEvent[]; projectId?: string; compact?: boolean; showDebug?: boolean; max?: number }) {
  const [events, setEvents] = useState<FeedEvent[]>(initial);
  const [connected, setConnected] = useState(false);
  useEffect(() => {
    const last = initial[0]?.id ?? "0";
    const es = new EventSource(`/api/events?after=${last}${projectId ? `&project=${projectId}` : ""}`);
    es.onopen = () => setConnected(true);
    es.onerror = () => setConnected(false);
    es.addEventListener("event", (m) => {
      const e = JSON.parse((m as MessageEvent).data) as FeedEvent;
      setEvents((prev) => (prev.some((p) => p.id === e.id) ? prev : [e, ...prev].slice(0, max)));
      // The rest of the page catches up at once, so the feed and the counts never disagree for long.
      window.dispatchEvent(new Event("atlas:changed"));
    });
    return () => es.close();
  }, [projectId, initial, max]);

  const shown = events.filter((e) => showDebug || e.severity !== "debug");
  return (
    <div>
      <div className="flex items-center gap-1.5 px-4 pt-3 pb-1 text-xs text-muted">
        <Dot tone={connected ? "ok" : "neutral"} /> {connected ? "Live" : "Connecting…"}
      </div>
      {!shown.length ? (
        <Empty title="No activity yet">Events appear here as the agent works.</Empty>
      ) : (
        <ul className="divide-y divide-line">
          {shown.map((e) => (
            <li key={e.id} className={cn("fade-in flex gap-2.5 px-4", compact ? "py-2" : "py-2.5")}>
              <span className="mt-1.5"><Dot tone={e.severity === "error" ? "err" : e.severity === "warning" ? "warn" : e.type.startsWith("email.sent") || e.type.endsWith("verified") ? "ok" : "accent"} label={e.severity === "error" ? "Problem:" : e.severity === "warning" ? "Warning:" : undefined} /></span>
              <div className="min-w-0 flex-1">
                <div className="text-[13px] leading-snug">{e.message}</div>
                <div className="mt-0.5 flex gap-2 text-xs text-muted">
                  <span className="whitespace-nowrap">{new Date(e.created_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</span>
                  {showDebug && <span className="font-mono">{e.type}</span>}
                  {!projectId && e.project_id && <Link className="truncate hover:text-fg" href={`/projects/${e.project_id}`}>{e.project_title}</Link>}
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
