import type { Db } from "../db/client";

export type Severity = "debug" | "info" | "warning" | "error";

export interface EventInput {
  workspaceId: string;
  projectId?: string | null;
  runId?: string | null;
  type: string;
  message: string;
  severity?: Severity;
  metadata?: Record<string, unknown>;
}

/** Persist a structured activity event. The UI streams these via SSE. */
export async function emitEvent(sql: Db, e: EventInput) {
  const [row] = await sql`
    insert into agent_events (workspace_id, project_id, run_id, type, severity, message, metadata)
    values (${e.workspaceId}, ${e.projectId ?? null}, ${e.runId ?? null}, ${e.type}, ${e.severity ?? "info"},
            ${e.message}, ${sql.json((e.metadata ?? {}) as never)})
    returning id`;
  if (e.projectId) {
    await sql`update projects set last_activity_at = now() where id = ${e.projectId}`;
  }
  return row.id as string;
}

export async function audit(
  sql: Db,
  a: { workspaceId: string; userId?: string | null; action: string; entity?: string; entityId?: string; metadata?: Record<string, unknown> },
) {
  await sql`insert into audit_logs (workspace_id, user_id, action, entity, entity_id, metadata)
            values (${a.workspaceId}, ${a.userId ?? null}, ${a.action}, ${a.entity ?? null}, ${a.entityId ?? null}, ${sql.json((a.metadata ?? {}) as never)})`;
}

export async function notify(sql: Db, n: { workspaceId: string; kind: string; title: string; body?: string; link?: string }) {
  await sql`insert into notifications (workspace_id, kind, title, body, link)
            values (${n.workspaceId}, ${n.kind}, ${n.title}, ${n.body ?? null}, ${n.link ?? null})`;
}

export async function listEvents(
  sql: Db,
  workspaceId: string,
  opts: { projectId?: string; runId?: string; type?: string; afterId?: number; limit?: number } = {},
) {
  const limit = Math.min(opts.limit ?? 50, 500);
  return sql<
    { id: string; project_id: string | null; run_id: string | null; type: string; severity: Severity; message: string; metadata: Record<string, unknown>; created_at: Date; project_title: string | null }[]
  >`
    select e.*, p.title as project_title from agent_events e
    left join projects p on p.id = e.project_id
    where e.workspace_id = ${workspaceId}
      ${opts.projectId ? sql`and e.project_id = ${opts.projectId}` : sql``}
      ${opts.runId ? sql`and e.run_id = ${opts.runId}` : sql``}
      ${opts.type ? sql`and e.type like ${opts.type.replace(/\*/g, "%")}` : sql``}
      ${opts.afterId ? sql`and e.id > ${opts.afterId}` : sql``}
    order by e.id ${opts.afterId ? sql`asc` : sql`desc`}
    limit ${limit}`;
}
