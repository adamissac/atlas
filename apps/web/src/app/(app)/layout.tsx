import { cachedSchemaStatus, changeMark, chatGPTStatus, config, db, overviewStats, workerMatches, workerStatus } from "@atlas/core";
import { LiveRefresh } from "@/components/live-refresh";
import { SchemaBehind } from "@/components/schema-behind";
import { Shell } from "@/components/shell";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const s = await requireSession();
  const sql = db();
  // Never render pages on a database older than this code: they would fail on missing tables. Say what's going on instead.
  const schema = await cachedSchemaStatus(sql);
  if (!schema.ok) return <SchemaBehind missing={schema.missing} applied={schema.dbHead} />;
  // Read first: anything that changes while this page renders makes the mark differ, so the page is read again.
  const mark = await changeMark(sql, s.workspaceId);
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
        macOnline: worker.macOnline,
        macOutdated: worker.workers.some((w) => w.online && w.mode !== "cloud" && !workerMatches(w.version)),
        cloudOnline: worker.cloudOnline, providerOk,
        counts: { inbox: stats.awaiting_approval + stats.unassigned_threads, unread_notifications: stats.unread_notifications },
        projects: projects.map((p) => ({ id: p.id, title: p.title, working: p.working })),
      }}
    >
      <LiveRefresh seen={mark} />
      {children}
    </Shell>
  );
}
