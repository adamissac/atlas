import type { Sql } from "../db/client";
import { projectScope, runAI } from "../ai/gate";
import { getProvider } from "../ai/registry";
import { FindEmailSchemaJson, FindEmailZ } from "../ai/schemas";
import { checkDuplicateOutreach } from "../domain/dedupe";
import { verifyAttachments } from "../domain/documents";
import { createDraft, validateDraftContent, type Validation } from "../domain/drafts";
import { emitEvent, notify } from "../domain/events";
import { isValidEmail, normalizeEmail } from "../domain/normalize";
import { getProject } from "../domain/projects";
import { SECURITY_POLICY } from "../domain/prompt";
import { getEmailAccount, listEmailAccounts, providerFor } from "../email/accounts";
import { autoSendIfOn } from "./autosend";
import { webVerifier, type StepDeps } from "./goal-loop";

/** Checks that depend on who the email goes to. Every other check is about the text, which does not change. */
const RECIPIENT_CHECKS = new Set(["Recipient", "Attachments", "Duplicate check"]);

/**
 * An email Atlas sent bounced. Atlas looks for another address for that person: one it already has, or one on a public
 * page that it then opens and checks itself (the model's word is never enough). If it finds one, the same email is
 * written to that address and waits for approval, or goes out if "Send without asking" is on and every check passes.
 * If not, the person's next step says so. One try per bounced email.
 */
export async function rescueBounce(sql: Sql, workspaceId: string, draftId: string, deps: StepDeps = {}) {
  const [d] = await sql`select d.id, d.kind, d.project_id, d.contact_id, v.id as version_id, v.to_email, v.subject, v.body_text, v.validation
    from email_drafts d join draft_versions v on v.draft_id = d.id and v.version = d.current_version
    where d.id = ${draftId} and d.workspace_id = ${workspaceId}`;
  if (!d?.contact_id || !["initial", "intro"].includes(d.kind)) return null;
  const [c] = await sql`select c.full_name, c.profile_url, o.name as organization from contacts c left join organizations o on o.id = c.organization_id
    where c.id = ${d.contact_id} and c.workspace_id = ${workspaceId}`;
  if (!c) return null;
  const bounced = normalizeEmail(d.to_email);
  const project = await getProject(sql, workspaceId, d.project_id);
  const giveUp = async (why: string) => {
    await sql`update project_contacts set next_action = ${`Email bounced. ${why}`}, updated_at = now() where project_id = ${d.project_id} and contact_id = ${d.contact_id}`;
    await emitEvent(sql, { workspaceId, projectId: d.project_id, type: "bounce.unresolved", message: `Email to ${c.full_name} bounced. ${why}`, metadata: { draftId }, severity: "warning" });
    await notify(sql, { workspaceId, kind: "bounce", title: `Email to ${c.full_name} bounced`, body: why, link: `/projects/${d.project_id}?tab=results&contact=${d.contact_id}` });
    return null;
  };
  // Already written again to another address (a second bounce report, or a retry): nothing more to do.
  const [again] = await sql`select 1 from email_drafts where workspace_id = ${workspaceId} and contact_id = ${d.contact_id} and kind = ${d.kind}
    and id <> ${draftId} and created_at > (select created_at from email_drafts where id = ${draftId}) and status not in ('rejected', 'superseded', 'failed') limit 1`;
  if (again) return null;

  // Everything already known to have bounced for this person.
  const tried = new Set((await sql<{ e: string }[]>`select a.email_normalized as e from contact_email_addresses a where a.workspace_id = ${workspaceId} and a.contact_id = ${d.contact_id}
    and exists (select 1 from email_messages m where m.workspace_id = ${workspaceId} and m.classification = 'delivery_failure' and m.body_text ilike '%' || a.email_normalized || '%')`).map((r) => r.e));
  tried.add(bounced);

  // 1. An address Atlas already has for them and checked on a page.
  const [have] = await sql`select email from contact_email_addresses where workspace_id = ${workspaceId} and contact_id = ${d.contact_id} and verified
    and not (email_normalized = any(${[...tried]}::text[])) order by created_at desc limit 1`;
  let next: string | null = have?.email ?? null;

  // 2. Otherwise look for one, and only keep it if the page really shows it.
  if (!next) {
    const provider = deps.provider ?? (await getProvider(sql, workspaceId, project.execution_config.provider));
    const r = await runAI(sql, provider, projectScope(project), {
      instructions: `${SECURITY_POLICY}\n\nFind this person's current work email address on a public page (their profile, lab or department page). Never guess an address from a pattern. If you cannot find one shown on a page, return null.`,
      input: `PERSON: ${c.full_name}${c.organization ? `, ${c.organization}` : ""}\nPROFILE: ${c.profile_url ?? "(none)"}\nBOUNCED: ${bounced}\nDo not return ${[...tried].join(", ")}.`,
      schema: FindEmailSchemaJson, schemaName: "find_email", model: project.execution_config.model || undefined, reasoningEffort: "low", webSearch: true,
    });
    const f = FindEmailZ.parse(r.output);
    if (f.email && isValidEmail(f.email) && !tried.has(normalizeEmail(f.email))) {
      const check = await (deps.verifier ?? webVerifier).email(f.email, f.source_url, c.profile_url);
      if (check.status === "verified") {
        const [own] = await sql`insert into contact_email_addresses (workspace_id, contact_id, email, email_normalized, source_url, verified)
          values (${workspaceId}, ${d.contact_id}, ${f.email.trim()}, ${normalizeEmail(f.email)}, ${f.source_url}, true)
          on conflict (workspace_id, email_normalized) do update set verified = true where contact_email_addresses.contact_id = ${d.contact_id} returning contact_id`;
        if (own) next = f.email.trim();
      }
    }
  }
  if (!next) return giveUp("Atlas couldn't find another address on a public page.");

  // 3. The same email to the new address: recipient checks run again, the text checks carry over.
  const accounts = (await listEmailAccounts(sql, workspaceId)).filter((a) => a.status === "connected");
  const providers = await Promise.all(accounts.map(async (a) => ({ label: a.provider === "mock" ? "Simulated mailbox" : `Gmail ${a.email}`, provider: providerFor(sql, await getEmailAccount(sql, workspaceId, a.id)) })));
  const dup = await checkDuplicateOutreach(sql, workspaceId, next, { providers });
  if (!dup.allowed) return giveUp(`Found ${next}, but ${dup.blockers[0]}`);
  const atts = await sql<{ version_id: string; filename: string; mime_type: string; sha256: string }[]>`select document_version_id as version_id, filename, mime_type, sha256
    from draft_attachments where draft_version_id = ${d.version_id}`;
  const fresh = validateDraftContent({
    to: next, subject: d.subject, body: d.body_text, verifiedEmails: [next], requiredAttachmentCount: atts.length, attachedCount: atts.length,
    attachmentProblems: await verifyAttachments(sql, atts), referenceTitles: [], kind: d.kind, duplicate: dup,
  });
  const before = (d.validation as Validation | null)?.checks ?? [];
  const checks = [...fresh.checks.filter((x) => RECIPIENT_CHECKS.has(x.name)), ...before.filter((x) => !RECIPIENT_CHECKS.has(x.name))];
  const validation: Validation = { passed: !checks.some((x) => x.status === "fail"), checks, validated_at: fresh.validated_at };
  const { draftId: newId } = await createDraft(sql, {
    workspaceId, projectId: d.project_id, contactId: d.contact_id, kind: d.kind, to: next, subject: d.subject, body: d.body_text, attachments: atts, validation,
    rationale: `The email to ${bounced} bounced. Same email, to ${next}.`, generatedBy: "ai",
  });
  await emitEvent(sql, { workspaceId, projectId: d.project_id, type: "bounce.rescued", message: `Email to ${c.full_name} bounced. Atlas found ${next} and wrote it again.`, metadata: { draftId: newId, bouncedDraftId: draftId } });
  if ((await autoSendIfOn(sql, workspaceId, newId)) === "sent") {
    await sql`update project_contacts set next_action = 'Sending to their other address', updated_at = now() where project_id = ${d.project_id} and contact_id = ${d.contact_id}`;
    return newId;
  }
  await sql`update project_contacts set status = 'drafted', next_action = 'Review draft', updated_at = now() where project_id = ${d.project_id} and contact_id = ${d.contact_id}`;
  await notify(sql, { workspaceId, kind: "bounce", title: `Email to ${c.full_name} bounced`, body: `Atlas found ${next}. The email is ready for your OK.`, link: `/approvals?draft=${newId}` });
  return newId;
}
