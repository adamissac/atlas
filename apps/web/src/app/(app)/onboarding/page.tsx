import Link from "next/link";
import { CheckCircle2, Circle } from "lucide-react";
import * as core from "@atlas/core";
import { Card, cn, PageHeader } from "@/components/ui";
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
  const steps: { done: boolean; title: string; detail: string; href: string; cta: string }[] = [
    { done: !!name, title: "Add your name", detail: name ?? "Used to sign your emails.", href: "/profile", cta: "Profile" },
    { done: !!resume, title: "Upload your résumé", detail: resume ? resume.filename : "Stays private.", href: resume ? `/files?doc=${resume.id}` : "/files", cta: "Files" },
    { done: confirmed > 0 && pending === 0, title: "Check your profile facts", detail: pending ? `${pending} to review` : confirmed ? `${confirmed} confirmed` : "Open your résumé and click “Add to my profile”.", href: "/profile", cta: "Profile" },
    { done: realMail.length > 0, title: "Connect Gmail", detail: realMail.length ? realMail.map((a) => a.email).join(", ") : "", href: "/integrations", cta: "Connect" },
    { done: worker.online, title: "Start the worker", detail: worker.online ? "Running" : "Run pnpm worker:dev on your Mac.", href: "/agents", cta: "Check" },
    { done: ai.length > 0, title: "Connect an AI", detail: ai.length ? ai.map((c) => (c.provider === "codex_local" ? "ChatGPT (Codex)" : "OpenAI API")).join(", ") : "Sign in to Codex, or add an OpenAI key.", href: "/integrations", cta: "Connect" },
    { done: projects.length > 0, title: "Create a project", detail: projects.length ? `${projects.length} so far` : "", href: "/projects/new", cta: "New project" },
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
      <PageHeader title="Get set up" sub={`${doneCount} of ${steps.length} done`} />
      <div className="mx-auto max-w-2xl space-y-4">
        <Card>
          <ol className="divide-y divide-line">
            {steps.map((x, i) => (
              <li key={x.title} className="flex items-start gap-3 px-4 py-3">
                {x.done ? <CheckCircle2 size={18} className="mt-0.5 text-ok" /> : <Circle size={18} className="mt-0.5 text-muted" />}
                <div className="min-w-0 flex-1">
                  <div className={cn("text-[13px] font-medium", x.done && "text-muted line-through decoration-muted/40")}>{i + 1}. {x.title}</div>
                  <div className="text-xs text-muted">{x.detail}</div>
                </div>
                {!x.done && <Link href={x.href} className="shrink-0 text-xs text-accent hover:underline">{x.cta}</Link>}
              </li>
            ))}
          </ol>
        </Card>
        <details>
          <summary className="cursor-pointer text-xs text-muted hover:text-fg">System check</summary>
          <ul className="mt-2 space-y-2 rounded-lg border border-line p-4 text-xs">
            {diag.map(([k, ok, d]) => <li key={k} className="flex items-start gap-2">{ok ? <CheckCircle2 size={14} className="mt-px text-ok" /> : <Circle size={14} className="mt-px text-warn" />}<span><span className="font-medium">{k}</span> — <span className="text-muted">{d}</span></span></li>)}
          </ul>
        </details>
      </div>
    </>
  );
}
