import { config, db, getProfile, listAIConnections, listDocuments, listEmailAccounts, TEMPLATES, workerStatus } from "@atlas/core";
import { PageHeader } from "@/components/ui";
import { requireSession } from "@/lib/session";
import { Wizard } from "./wizard";

export const metadata = { title: "New project" };

export default async function NewProject() {
  const s = await requireSession();
  const sql = db();
  const [docs, accounts, conns, profile, worker, templates] = await Promise.all([
    listDocuments(sql, s.workspaceId), listEmailAccounts(sql, s.workspaceId), listAIConnections(sql, s.workspaceId), getProfile(sql, s.workspaceId), workerStatus(sql),
    sql`select id, name, content from prompt_templates where workspace_id = ${s.workspaceId} order by created_at desc`,
  ]);
  return (
    <>
      <PageHeader crumb="Projects / New" title="New project" sub="Configure once; the agent works within these limits until you pause it." />
      <Wizard
        templates={TEMPLATES}
        savedPrompts={templates.map((t) => ({ id: t.id, name: t.name, content: t.content }))}
        documents={docs.map((d) => ({ id: d.id, title: d.title, filename: d.filename, category: d.category, isDefaultResume: d.is_default_resume, extraction: d.extraction_status }))}
        accounts={accounts.filter((a) => a.status === "connected").map((a) => ({ id: a.id, email: a.email, provider: a.provider }))}
        providers={{
          codex_local: conns.find((c) => c.provider === "codex_local")?.status ?? "unverified",
          openai_api: conns.find((c) => c.provider === "openai_api")?.status ?? "disconnected",
          simulated: config.simulatedProviders ? "connected" : "disabled",
        }}
        openaiModels={(conns.find((c) => c.provider === "openai_api")?.config?.models as string[] | undefined) ?? []}
        profile={{ name: (profile.profile as { full_name?: string }).full_name ?? "", signature: (profile.profile as { signature?: string }).signature ?? "", facts: profile.facts.filter((f) => f.status === "confirmed").length, pending: profile.facts.filter((f) => f.status === "pending_review").length }}
        workerOnline={worker.online}
      />
    </>
  );
}
