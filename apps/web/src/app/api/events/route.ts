import { db, listEvents } from "@atlas/core";
import { apiSession } from "@/lib/session";

export const dynamic = "force-dynamic";
// Vercel ends a function after its time limit, so the stream closes itself first and the browser reconnects.
export const maxDuration = 60;

/** Server-Sent Events stream of agent_events for the signed-in workspace (polls the table every 1.5 s). */
export async function GET(req: Request) {
  const s = await apiSession();
  if (!s) return new Response("Unauthorized", { status: 401 });
  const url = new URL(req.url);
  const projectId = url.searchParams.get("project") ?? undefined;
  // On reconnect the browser sends the last id it saw in Last-Event-ID.
  let after = Number(req.headers.get("last-event-id") ?? url.searchParams.get("after") ?? 0) || 0;
  const endAt = Date.now() + 50_000;
  const enc = new TextEncoder();
  let closed = false;
  req.signal.addEventListener("abort", () => { closed = true; });

  const stream = new ReadableStream({
    async start(controller) {
      controller.enqueue(enc.encode(`retry: 3000\n\n`));
      let ticks = 0;
      while (!closed && Date.now() < endAt) {
        try {
          const rows = await listEvents(db(), s.workspaceId, { projectId, afterId: after, limit: 100 });
          for (const e of rows) {
            after = Math.max(after, Number(e.id));
            controller.enqueue(enc.encode(`event: event\nid: ${e.id}\ndata: ${JSON.stringify(e)}\n\n`));
          }
          if (++ticks % 10 === 0) controller.enqueue(enc.encode(`: keep-alive\n\n`));
        } catch {
          break;
        }
        await new Promise((r) => setTimeout(r, 1500));
      }
      try { controller.close(); } catch { /* already closed */ }
    },
  });
  return new Response(stream, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive" } });
}
