import { db } from "@atlas/core";
import { apiSession } from "@/lib/session";

export const dynamic = "force-dynamic";

/** The side assistant uses the existing project chat, not a second conversation store. */
export async function GET(req: Request) {
  const s = await apiSession();
  const headers = { "Cache-Control": "private, no-store" };
  if (!s) return Response.json({ error: "Sign in again." }, { status: 401, headers });
  const projectId = new URL(req.url).searchParams.get("projectId") ?? "";
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(projectId)) {
    return Response.json({ error: "Choose a project." }, { status: 400, headers });
  }
  const sql = db();
  const [p] = await sql`select id from projects where id = ${projectId} and workspace_id = ${s.workspaceId}`;
  if (!p) return Response.json({ error: "Project not found." }, { status: 404, headers });
  const messages = await sql`select id, role, kind, content, status, created_at from agent_messages
    where workspace_id = ${s.workspaceId} and project_id = ${projectId}
    order by created_at desc, id desc limit 60`;
  return Response.json({ messages: [...messages].reverse() }, { headers });
}
