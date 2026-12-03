import { assistantThread, db, pastConversations, resolveContext, workerStatus } from "@atlas/core";
import { apiSession } from "@/lib/session";

export const dynamic = "force-dynamic";

/**
 * One Ask Atlas conversation. Which one follows from what the user is looking at (?project, ?draft, ?thread), resolved the
 * same way as when a message is sent, so a question asked beside an email is found again after a reload. Read-only.
 */
export async function GET(req: Request) {
  const s = await apiSession();
  const headers = { "Cache-Control": "private, no-store" };
  if (!s) return Response.json({ error: "Sign in again." }, { status: 401, headers });
  const q = new URL(req.url).searchParams;
  const sql = db();
  const c = await resolveContext(sql, s.workspaceId, { projectId: q.get("project") ?? undefined, draftId: q.get("draft") ?? undefined, threadId: q.get("thread") ?? undefined });
  const past = q.get("past") ?? undefined; // one earlier chat, by the moment it was closed
  const [messages, worker, earlier] = await Promise.all([assistantThread(sql, s.workspaceId, c.projectId ?? null, 60, past), workerStatus(sql), pastConversations(sql, s.workspaceId, c.projectId ?? null)]);
  return Response.json({ messages, earlier, projectId: c.projectId ?? null, macOnline: worker.macOnline }, { headers });
}
