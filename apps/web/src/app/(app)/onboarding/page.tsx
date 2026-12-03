import Link from "next/link";
import { CheckCircle2, Circle } from "lucide-react";
import * as core from "@atlas/core";
import { Card, CardHeader, cn, PageHeader } from "@/components/ui";
import { requireSession } from "@/lib/session";

export const metadata = { title: "Setup" };

export default async function Onboarding() {
  const s = await requireSession();
  const sql = core.db();
  const [profile, docs, accounts, conns, worker, projects] = await Promise.all([
    core.getProfile(sql, s.workspaceId), core.listDocuments(sql, s.workspaceId), core.listEmailAccounts(sql, s.workspaceId),
    core.listAIConnections(sql, s.workspaceId), core.workerStatus(sql), core.listProjects(sql, s.workspaceId, { includeArchived: true }),
  ]);
  const name = (profile.profile as { full_name?: string }).full_name;
  const resume = docs.find((d) => d.is_default_resume) ?? docs.find((d) => d.category === "resume");
  const confirmed = profile.facts.filter((f) => f.status === "confirmed").length;
  const pending = profile.facts.filter((f) => f.status === "pending_review").length;
  const ai = conns.filter((c) => c.status === "connected" && c.provider !== "simulated");
  const realMail = accounts.filter((a) => a.provider !== "mock" && a.status === "connected");
  const steps: { done: boolean; title: string; detail: string; href: string; cta: string; optional?: boolean }[] = [
    { done: true, title: "Create your owner account", detail: `Signed in as ${s.email}.`, href: "/settings", cta: "Settings" },
    { done: !!name, title: "Add your name and signature", detail: name ? `Profile name: ${name}` : "Used as the sender name and email signature.", href: "/profile", cta: "Open profile" },
    { done: !!resume, title: "Upload your résumé", detail: resume ? `${resume.filename}${resume.is_default_resume ? " (default)" : " — set it as default résumé in the File Library"}` : "Stored privately; attached only to emails you approve.", href: resume ? `/files?doc=${resume.id}` : "/files", cta: "File library" },
    { done: confirmed > 0 && pending === 0, title: "Import and confirm profile facts", detail: pending ? `${pending} imported facts await your review.` : confirmed ? `${confirmed} confirmed facts.` : "Open your résumé in the File Library and choose “Import into profile”.", href: "/profile", cta: "Review facts" },
    { done: realMail.length > 0, title: "Connect Gmail", detail: realMail.length ? realMail.map((a) => a.email).join(", ") : core.config.googleClientId ? "Authorize Atlas to read relevant mail and create drafts." : "Requires a Google OAuth client first (see SETUP.md).", href: "/integrations", cta: "Integrations" },
    { done: worker.online, title: "Start the worker", detail: worker.online ? `Online: ${worker.workers.filter((w) => w.online).map((w) => w.worker_id).join(", ")}` : "Run `pnpm worker:dev` on your Mac (or install the launch agent).", href: "/agents", cta: "AI agents" },
    { done: ai.length > 0, title: "Verify an AI provider", detail: ai.length ? ai.map((c) => core.PROVIDER_LABEL[c.provider]).join(", ") : "Run `codex login` on the worker machine, then “Check now” — or add an OpenAI API key (paid).", href: "/integrations", cta: "Integrations" },
    { done: projects.length > 0, title: "Create your first project", detail: projects.length ? `${projects.length} project(s).` : "Start from the Undergraduate Research template or a blank project.", href: "/projects/new", cta: "New project" },
  ];
  let storageOk = true;
  try { await core.storage().put(`healthcheck/${s.workspaceId}`, Buffer.from("ok"), "text/plain"); await core.storage().remove(`healthcheck/${s.workspaceId}`); } catch { storageOk = false; }
  const diag: [string, boolean, string][] = [
    ["Database", true, "Connected; migrations applied"],
    ["Encryption key", (() => { try { return !!core.config.encryptionKey; } catch { return false; } })(), "ATLAS_ENCRYPTION_KEY is a valid 32-byte key"],
    ["File storage", storageOk, `${core.config.storageDriver} storage is writable`],
    ["App URL", !!core.config.appUrl, core.config.appUrl],
    ["Google OAuth client", !!(core.config.googleClientId && core.config.googleClientSecret), core.config.googleClientId ? "Configured" : "GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET not set"],
    ["Simulated providers", !core.config.simulatedProviders, core.config.simulatedProviders ? "ENABLED — test data only; disable for real use" : "Disabled"],
  ];
  const doneCount = steps.filter((x) => x.done).length;
  return (
    <>
      <PageHeader crumb="Setup" title="Set up Atlas" sub={`${doneCount} of ${steps.length} steps complete. Each check reflects real state.`} />
      <div className="grid gap-4 xl:grid-cols-[1fr_380px]">
        <Card>
          <ol className="divide-y divide-line">
            {steps.map((x, i) => (
              <li key={x.title} className="flex items-start gap-3 px-4 py-3">
                {x.done ? <CheckCircle2 size={18} className="mt-0.5 text-ok" /> : <Circle size={18} className="mt-0.5 text-muted" />}
                <div className="min-w-0 flex-1">
                  <div className={cn("text-[13px] font-medium", x.done && "text-muted line-through decoration-muted/40")}>{i + 1}. {x.title}</div>
                  <div className="text-xs text-muted">{x.detail}</div>
                </div>
                <Link href={x.href} className="shrink-0 text-xs text-accent hover:underline">{x.cta}</Link>
              </li>
            ))}
          </ol>
        </Card>
        <Card>
          <CardHeader title="Diagnostics" />
          <ul className="space-y-2 p-4 text-xs">
            {diag.map(([k, ok, d]) => <li key={k} className="flex items-start gap-2">{ok ? <CheckCircle2 size={14} className="mt-px text-ok" /> : <Circle size={14} className="mt-px text-warn" />}<span><span className="font-medium">{k}</span> — <span className="text-muted">{d}</span></span></li>)}
          </ul>
        </Card>
      </div>
    </>
  );
}
