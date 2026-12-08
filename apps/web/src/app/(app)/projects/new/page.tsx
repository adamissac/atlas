import { AtlasProvider, atlasModelsOnline, chatGPTStatus, config, db, getProfile, listAIConnections, listDocuments, listEmailAccounts, newProjectAI, TEMPLATES, workerStatus } from "@atlas/core";
import Link from "next/link";
import { Composer } from "@/components/composer";
import { PageHeader } from "@/components/ui";
import { requireSession } from "@/lib/session";
import { ProjectForm } from "./project-form";

export const metadata = { title: "New project" };

export default async function NewProject({ searchParams }: { searchParams: Promise<{ manual?: string }> }) {
  const s = await requireSession();
  if (!(await searchParams).manual) {
    return (
      <div className="mx-auto max-w-3xl">
        <PageHeader title="New project" sub="Say what you want. Atlas works out the rest and shows you before anything starts" />
        <Composer autoFocus />
        <p className="mt-6 text-xs text-muted"><Link href="/projects/new?manual=1" className="underline hover:text-fg">Set every option yourself instead</Link></p>
      </div>
    );
  }
  const sql = db();
  const [docs, accounts, conns, profile, worker, templates, atlasOn, chosen] = await Promise.all([
    listDocuments(sql, s.workspaceId), listEmailAccounts(sql, s.workspaceId), listAIConnections(sql, s.workspaceId), getProfile(sql, s.workspaceId), workerStatus(sql),
    sql`select id, name, content from prompt_templates where workspace_id = ${s.workspaceId} order by created_at desc`,
    atlasModelsOnline(), newProjectAI(sql, s.workspaceId),
  ]);
  return (
    <>
      <PageHeader title="New project" crumb={<Link href="/projects/new" className="hover:text-fg">← Just describe it instead</Link>} />
      <ProjectForm
        storageKey={`atlas:new-project:${s.workspaceId}`}
        templates={TEMPLATES}
        savedPrompts={templates.map((t) => ({ id: t.id, name: t.name, content: t.content }))}
        documents={docs.map((d) => ({ id: d.id, title: d.title, filename: d.filename, category: d.category, isDefaultResume: d.is_default_resume }))}
        accounts={accounts.filter((a) => a.status === "connected").map((a) => ({ id: a.id, email: a.email }))}
        chosen={chosen} atlasWebSearch={new AtlasProvider().getCapabilities().webSearch}
        providers={{
          atlas: atlasOn ? "connected" : "disconnected",
          codex_local: chatGPTStatus(conns).status,
          openai_api: conns.find((c) => c.provider === "openai_api")?.status ?? "disconnected",
          simulated: config.simulatedProviders ? "connected" : "disabled",
        }}
        openaiModels={(conns.find((c) => c.provider === "openai_api")?.config?.models as string[] | undefined) ?? []}
        profile={{ name: (profile.profile as { full_name?: string }).full_name ?? "", signature: (profile.profile as { signature?: string }).signature ?? "", facts: profile.facts.filter((f) => f.status === "confirmed" && !f.is_private).length, links: profile.facts.filter((f) => f.status === "confirmed" && f.section === "links").length, hasResume: docs.some((d) => d.is_default_resume) }}
        workerOnline={worker.macOnline}
      />
    </>
  );
}
