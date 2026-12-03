import { config, db, overviewStats, workerStatus } from "@atlas/core";
import { Shell } from "@/components/shell";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const s = await requireSession();
  const sql = db();
  const [stats, worker, conns, projects] = await Promise.all([
    overviewStats(sql, s.workspaceId),
    workerStatus(sql),
    sql`select provider, status from ai_connections where workspace_id = ${s.workspaceId}`,
    sql<{ id: string; title: string }[]>`select id, title from projects where workspace_id = ${s.workspaceId} and status <> 'archived' order by last_activity_at desc nulls last limit 30`,
  ]);
  const codex = conns.find((c) => c.provider === "codex_local");
  const openai = conns.find((c) => c.provider === "openai_api");
  const providerOk = codex?.status === "connected" || openai?.status === "connected";
  const providerLabel = codex?.status === "connected" ? "Codex ready" : openai?.status === "connected" ? "OpenAI API ready" : "No AI provider verified";
  return (
    <Shell
      productName={config.productName}
      workspace={s.workspaceName}
      status={{
        workerOnline: worker.online, workerLastSeen: worker.workers[0]?.last_seen_at?.toISOString() ?? null, providerOk, providerLabel,
        counts: { awaiting_approval: stats.awaiting_approval, unassigned_threads: stats.unassigned_threads, unread_notifications: stats.unread_notifications },
        projects: [...projects],
      }}
    >
      {children}
    </Shell>
  );
}
