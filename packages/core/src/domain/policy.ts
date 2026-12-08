import type { Db } from "../db/client";
import { normalizeEmail } from "./normalize";

/**
 * Outreach policy, enforced in backend code on every path that prepares or sends email
 * (agent drafts, regeneration, follow-ups, mailbox drafts, sends). Nothing an AI model, web page,
 * document or email says can change these rules: they come only from project settings and the database.
 */
export class PolicyError extends Error {
  constructor(message: string, public code: "research_only" | "domain" | "suppressed" | "paused" | "invalid") {
    super(message);
  }
}

export function allowedDomains(emailConfig: Record<string, unknown> | null | undefined) {
  return String(emailConfig?.allowed_recipient_domains ?? "")
    .split(/[\s,;]+/)
    .filter(Boolean)
    .map((d) => d.toLowerCase().replace(/^@/, ""));
}

export function domainAllowed(email: string, domains: string[]) {
  if (!domains.length) return true;
  const d = normalizeEmail(email).split("@").pop() ?? "";
  return domains.some((x) => d === x || d.endsWith("." + x));
}

export async function isWorkspacePaused(sql: Db, workspaceId: string) {
  const [w] = await sql`select outreach_paused from workspaces where id = ${workspaceId}`;
  return !!w?.outreach_paused;
}

/**
 * Throws PolicyError if outreach to `email` is not allowed for this project (or, with no project, at all).
 * `forSend` additionally requires the workspace-wide stop to be off.
 */
export async function assertOutreachAllowed(
  sql: Db,
  p: { workspaceId: string; projectId: string | null; email: string; contactId?: string | null; forSend?: boolean },
) {
  // A standalone email (a reply or a one-off the owner asked for) has no project rules; the do-not-contact list and the
  // workspace-wide stop still apply to it.
  if (p.projectId) {
    const [proj] = await sql`select execution_config, email_config from projects where id = ${p.projectId} and workspace_id = ${p.workspaceId}`;
    if (!proj) throw new PolicyError("Project not found", "invalid");
    if (proj.execution_config?.mode === "research_only") throw new PolicyError("This project is research-only: no emails are prepared or sent.", "research_only");
    if (!domainAllowed(p.email, allowedDomains(proj.email_config))) throw new PolicyError(`${p.email} is outside this project's allowed recipient domains.`, "domain");
  }
  const e = normalizeEmail(p.email);
  const [s] = await sql`select reason from contact_suppressions where workspace_id = ${p.workspaceId}
    and (email_normalized = ${e} ${p.contactId ? sql`or email_normalized in (select email_normalized from contact_email_addresses where contact_id = ${p.contactId})` : sql``}) limit 1`;
  if (s) throw new PolicyError(`Recipient is on the do-not-contact list (${s.reason}).`, "suppressed");
  if (p.forSend && (await isWorkspacePaused(sql, p.workspaceId))) throw new PolicyError("All outreach is paused. Resume it in Settings first.", "paused");
}
