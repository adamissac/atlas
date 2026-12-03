import { assistantThread, db, workerStatus } from "@atlas/core";
import { apiSession } from "@/lib/session";

export const dynamic = "force-dynamic";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One Ask Atlas conversation: a project's (?project=id) or the general one. Read-only; writes go through server actions. */
export async function GET(req: Request) {
  const s = await apiSession();
  const headers = { "Cache-Control": "private, no-store" };
  if (!s) return Response.json({ error: "Sign in again." }, { status: 401, headers });
  const project = new URL(req.url).searchParams.get("project") ?? "";
  if (project && !UUID.test(project)) return Response.json({ error: "Unknown project." }, { status: 400, headers });
  const sql = db();
  if (project && !(await sql`select 1 from projects where id = ${project} and workspace_id = ${s.workspaceId}`).length) {
    return Response.json({ error: "Project not found." }, { status: 404, headers });
  }
  const [messages, worker] = await Promise.all([assistantThread(sql, s.workspaceId, project || null), workerStatus(sql)]);
  return Response.json({ messages, macOnline: worker.macOnline }, { headers });
}
