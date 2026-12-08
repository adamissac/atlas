import { assistantThread, chatGPTStatus, config, db, describeContext, followProject, listAIConnections, pastConversations, resolveContext, workerStatus, type ProjectFollow } from "@atlas/core";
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
  const c = await resolveContext(sql, s.workspaceId, { projectId: q.get("project") ?? undefined, draftId: q.get("draft") ?? undefined, threadId: q.get("thread") ?? undefined,
    contactId: q.get("contact") ?? undefined, documentId: q.get("doc") ?? undefined });
  const past = q.get("past") ?? undefined; // one earlier chat, by the moment it was closed
  const [messages, worker, earlier, conns, looking] = await Promise.all([
    assistantThread(sql, s.workspaceId, c.projectId ?? null, 60, past), workerStatus(sql), pastConversations(sql, s.workspaceId, c.projectId ?? null, q.get("find") ?? undefined), listAIConnections(sql, s.workspaceId),
    describeContext(sql, s.workspaceId, c),
  ]);
  // Why an answer may not be coming: no AI connected at all, or the Mac (where the ChatGPT plan runs) is off.
  const aiReady = config.simulatedProviders || chatGPTStatus(conns).status === "connected" || conns.some((x) => x.provider === "openai_api" && x.status === "connected");
  // A project started from this chat is followed in it: its steps and the emails it wrote (newest two such projects).
  const started = [...new Set(messages.flatMap((m) => (m.actions as { status: string; summary: string; link: string | null }[])
    .filter((a) => a.status === "done" && /^(New project|Start work)/.test(a.summary))
    .map((a) => a.link?.match(/^\/projects\/([0-9a-f-]{36})$/)?.[1]).filter((x): x is string => !!x)))].slice(-2);
  const follows: Record<string, ProjectFollow> = {};
  if (!past) for (const id of started) { const f = await followProject(sql, s.workspaceId, id); if (f) follows[id] = f; }
  return Response.json({ messages, earlier, follows, projectId: c.projectId ?? null, looking, macOnline: worker.macOnline, aiReady }, { headers });
}
