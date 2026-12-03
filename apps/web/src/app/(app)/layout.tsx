import { chatGPTStatus, config, db, overviewStats, workerStatus } from "@atlas/core";
import { Shell } from "@/components/shell";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const s = await requireSession();
  const sql = db();
  const [stats, worker, conns, projects] = await Promise.all([
    overviewStats(sql, s.workspaceId),
    workerStatus(sql),
    sql<{ provider: string; status: string; config: Record<string, unknown> }[]>`select provider, status, config from ai_connections where workspace_id = ${s.workspaceId}`,
    sql<{ id: string; title: string; working: boolean }[]>`select p.id, p.title, exists (select 1 from ai_runs r where r.project_id = p.id and r.status in ('queued', 'running')) as working
      from projects p where p.workspace_id = ${s.workspaceId} and p.status <> 'archived' order by p.last_activity_at desc nulls last, p.created_at desc limit 30`,
  ]);
  const providerOk = chatGPTStatus(conns).status === "connected" || conns.some((c) => c.provider === "openai_api" && c.status === "connected");
  return (
    <Shell
      productName={config.productName}
      workspace={s.workspaceName}
      status={{
        macOnline: worker.macOnline, cloudOnline: worker.cloudOnline, providerOk,
        counts: { inbox: stats.awaiting_approval + stats.unassigned_threads, unread_notifications: stats.unread_notifications },
        projects: projects.map((p) => ({ id: p.id, title: p.title, working: p.working })),
      }}
    >
      {children}
    </Shell>
  );
}
