import { checkStatements, claimsUsed, exclusionHits, similarity, support } from "./quality";
import { assertOutreachAllowed } from "./policy";
import { enqueue } from "../workflow/queue";
import { newRfcMessageId } from "../email/mime";
import type { Db, Sql } from "../db/client";
import { sha256 } from "../security/crypto";
import { verifyAttachments } from "./documents";
import type { DuplicateCheck } from "./dedupe";
import { audit, emitEvent } from "./events";
import { isValidEmail, normalizeEmail } from "./normalize";
import { assertTransition, DraftTransitions } from "./state";

/** initial: outreach a project writes. direct: a one-off email the owner asked for by name, with or without a project. */
export type DraftKind = "initial" | "follow_up" | "reply" | "intro" | "direct";

export interface Check { name: string; status: "pass" | "warn" | "fail"; detail: string }
export interface Validation { passed: boolean; checks: Check[]; validated_at: string }

/**
 * What an approval is bound to: recipient, subject, body and each attached file (its bytes' hash and, for versions made
 * from now on, the name it is sent under). Approvals compare stored hashes, so older versions keep their older hash.
 */
export function contentHash(v: { to: string; subject: string; body: string; attachmentShas: string[]; attachmentNames?: string[] }) {
  const base = { to: normalizeEmail(v.to), subject: v.subject, body: v.body, att: [...v.attachmentShas].sort() };
  return sha256(JSON.stringify(v.attachmentNames ? { ...base, names: [...v.attachmentNames].sort() } : base));
}

const FLATTERY = [/\bgroundbreaking\b/i, /\brenowned\b/i, /\bworld[- ]class\b/i, /\bI(?:'| a)m a huge fan\b/i, /\bincredible work\b/i, /\bamazing research\b/i, /\bpioneer(ing)?\b/i, /\blegendary\b/i];
const OVERCLAIM = [/\bI (?:have )?(?:thoroughly |carefully )?read your (?:entire |full )?paper\b/i, /\bexpert in\b/i, /\bextensive experience\b/i, /\bI (?:have )?mastered\b/i];

export function parseLengthRange(s?: string): [number, number] {
  const m = (s ?? "").match(/(\d+)\s*[-–]\s*(\d+)/);
  return m ? [Number(m[1]), Number(m[2])] : [120, 250];
}

/** Deterministic validation run on every generated or edited version. */
/**
 * Where a reply goes: the address they asked replies to go to (their Reply-To), else the sender. When the two differ, a
 * warn check says so, so the person sees it before approving: it is usually an assistant or a shared inbox, but it is
 * their call.
 */
export function replyRecipient(m: { from_email: string; reply_to_email?: string | null }): { to: string; check: Check | null } {
  const to = m.reply_to_email && normalizeEmail(m.reply_to_email) !== normalizeEmail(m.from_email) ? m.reply_to_email : m.from_email;
  return {
    to,
    check: to === m.from_email ? null : { name: "Reply-To", status: "warn", detail: `They asked for replies to go to ${to} (their Reply-To), so this goes there, not to ${m.from_email}. Check that's right before approving.` },
  };
}

export function validateDraftContent(input: {
  to: string;
  subject: string;
  body: string;
  verifiedEmails: string[];
  requiredAttachmentCount: number;
  attachedCount: number;
  attachmentProblems: string[];
  referenceTitles: string[];
  /** Titles found on a page that names the recipient, but not as an author: their lab's work (B05). */
  labTitles?: string[];
  targetLength?: string;
  duplicate?: DuplicateCheck;
  kind: DraftKind;
  /** Profile facts the AI says it used. Omit for emails a person wrote. */
  senderFacts?: string[];
  /** Everything Atlas knows about the user (facts and document text). With it, each used fact is checked against the record. */
  knownAboutUser?: string[];
  /** What the recipient-facing statements can rest on: verified research claims and their source text. */
  researchSources?: string[];
  /** The user asked for this length themselves ("make it shorter"), so the project's usual length is not a reason to flag it. */
  lengthIsUsersCall?: boolean;
  /** The user's "never mention" rules in force for this email. */
  neverMention?: string[];
  /** Emails the user approved as examples of their voice. With two or more, a draft far longer than they write is pointed out. */
  userExamples?: string[];
  /** Other recent emails in the same project, to catch a copy with the name swapped. */
  otherDrafts?: { to: string; body: string }[];
}): Validation {
  const checks: Check[] = [];
  const add = (name: string, status: Check["status"], detail: string) => checks.push({ name, status, detail });

  if (!isValidEmail(input.to)) add("Recipient", "fail", `“${input.to}” is not a valid address.`);
  else if (!input.verifiedEmails.map(normalizeEmail).includes(normalizeEmail(input.to))) add("Recipient", "fail", "Recipient address is not a verified, source-backed address for this contact.");
  else add("Recipient", "pass", "Recipient matches a source-verified address.");

  if (!input.subject.trim()) add("Subject", "fail", "Subject is empty.");
  else if (input.subject.length > 120) add("Subject", "warn", "Subject is long.");
  else add("Subject", "pass", "Subject present.");

  if (/\[[A-Z][^\]]{0,40}\]|\{\{|\}\}|<insert|\bTODO\b|lorem ipsum/i.test(input.body + input.subject)) add("Placeholders", "fail", "Message contains unfilled placeholder text.");
  else add("Placeholders", "pass", "No placeholder text.");

  const words = input.body.trim().split(/\s+/).filter(Boolean).length;
  const [lo, hi] = parseLengthRange(input.targetLength);
  const floor = input.kind === "initial" ? 30 : 8; // a follow-up or reply may be two lines
  if (words < floor || words > 450) add("Length", "fail", `${words} words — outside acceptable bounds.`);
  else if (input.kind === "initial" && !input.lengthIsUsersCall && (words < lo * 0.75 || words > hi * 1.25)) add("Length", "warn", `${words} words (target ${lo}-${hi}).`);
  else add("Length", "pass", `${words} words.`);

  const flattery = FLATTERY.filter((re) => re.test(input.body));
  add("Tone", flattery.length ? "warn" : "pass", flattery.length ? "Contains generic flattery; consider rewording." : "No generic flattery detected.");

  const over = OVERCLAIM.filter((re) => re.test(input.body));
  add("Claims", over.length ? "warn" : "pass", over.length ? "Possible overclaim (e.g. having read a full paper or expertise). Verify against your profile." : "No overclaiming phrases detected.");

  // A paper is often referred to by its short name ("GraspFlow" for "GraspFlow: Learning ..."), so accept either.
  const forms = (t: string) => { const full = t.toLowerCase().trim(); const short = full.split(/[:\u2014]| - /)[0].trim(); return [full.slice(0, 40), ...(short.length >= 4 && short !== full ? [short] : [])]; };
  if (input.kind === "initial" && input.labTitles?.length) {
    // "your paper X" about a paper of their lab that they aren't confirmed to have written.
    const sentences = `${input.subject}. ${input.body}`.toLowerCase().split(/(?<=[.!?])\s+|\n+/);
    const owned = input.labTitles.filter((t) => t && sentences.some((sn) => forms(t).some((f) => sn.includes(f)) && /\b(your|you)\b/.test(sn) && !/\byour (lab|group|team|lab's|group's|team's)\b/.test(sn)));
    if (owned.length) add("Whose work", "warn", `Atlas found ${owned.map((t) => `“${t.slice(0, 80)}”`).join(" and ")} on their lab's page, but couldn't confirm they are an author. Call it their lab's work, or check the author list.`);
  }
  if (input.kind === "initial" && input.referenceTitles.length) {
    const lower = input.body.toLowerCase();
    const hit = input.referenceTitles.some((t) => t && forms(t).some((f) => lower.includes(f)));
    add("Research reference", hit ? "pass" : "warn", hit ? "References a verified publication/project from research." : "Does not reference any verified publication title from the research record.");
  }

  if (input.kind === "initial" && input.senderFacts) {
    const n = input.senderFacts.filter((f) => f.trim()).length;
    const loose = input.knownAboutUser ? input.senderFacts.filter((f) => f.trim() && support(f, input.knownAboutUser!) < 0.5) : [];
    if (!n) add("About you", "warn", "Says nothing specific about you. Add your résumé, links and a few facts in Library › Memory, then ask for a rewrite.");
    else if (loose.length) add("About you", "warn", `Check this against your record, Atlas couldn't find it there: ${loose.map((f) => `“${f.slice(0, 90)}”`).join("; ")}`);
    else add("About you", "pass", `Uses ${n} fact${n === 1 ? "" : "s"} from your memory or résumé.`);
  }

  // The email's own sentences against the record, for anything Atlas wrote (a person's own words are theirs to vouch for).
  if (input.knownAboutUser && input.kind !== "reply") {
    const st = checkStatements(`${input.subject}. ${input.body}`, { aboutUser: input.knownAboutUser, sources: input.researchSources ?? [] });
    if (st.fail.length) add("Facts in the email", "fail", `Says something about you that isn't in your record. Fix it or remove it: ${st.fail.join("; ")}`);
    else if (st.warn.length) add("Facts in the email", "warn", `Check before approving: ${st.warn.join("; ")}`);
    else add("Facts in the email", "pass", "No number, year or claim Atlas could check disagrees with your record or the sources. Atlas checks numbers, units and wording, not meaning: read it once yourself.");
  }

  const broken = exclusionHits(`${input.subject}\n${input.body}`, input.neverMention ?? []);
  if (broken.length) add("Never mention", "fail", `Mentions something you said to leave out: ${broken.map((b) => `“${b.slice(0, 80)}”`).join("; ")}`);
  else if (input.neverMention?.length) add("Never mention", "pass", "Leaves out everything you said to leave out.");

  const samples = (input.userExamples ?? []).map((e) => e.trim().split(/\s+/).length).filter((n) => n >= 20);
  if (samples.length >= 2 && !input.lengthIsUsersCall) {
    const usual = Math.round(samples.reduce((a, b) => a + b, 0) / samples.length);
    if (words > usual * 1.6) add("Like your examples", "warn", `${words} words. The emails you saved as examples run about ${usual}. Ask for a shorter one, or leave it.`);
    else add("Like your examples", "pass", `About as long as the emails you saved as examples (${usual} words).`);
  }

  const twin = (input.otherDrafts ?? []).map((o) => ({ to: o.to, s: similarity(input.body, o.body) })).sort((a, b) => b.s - a.s)[0];
  if (twin && twin.s >= 0.6) add("Not a copy", "warn", `Nearly the same text as the email to ${twin.to}. A personal email should differ in more than the name.`);
  else if (input.otherDrafts?.length) add("Not a copy", "pass", "Differs from the other emails in this project.");

  if (input.requiredAttachmentCount > input.attachedCount) add("Attachments", "fail", "A required attachment is missing.");
  else if (input.attachmentProblems.length) add("Attachments", "fail", input.attachmentProblems.join("; "));
  else add("Attachments", "pass", input.attachedCount ? `${input.attachedCount} attachment(s) verified (exists, checksum).` : "No attachments required.");

  if (input.duplicate) {
    if (!input.duplicate.allowed && input.kind === "initial") add("Duplicate check", "fail", input.duplicate.blockers.join(" "));
    else {
      // Atlas has no Outlook connector, so "Outlook was not checked" is true of every email. It is said in the detail, not raised as a thing to fix.
      const actionable = input.duplicate.warnings.filter((w) => !/Outlook is not connected/.test(w));
      add("Duplicate check", actionable.length ? "warn" : "pass", actionable.join(" ") || `Checked: ${input.duplicate.coverage.join(", ")}. Outlook mail is not checked.`);
    }
  }

  return { passed: !checks.some((c) => c.status === "fail"), checks, validated_at: new Date().toISOString() };
}

export class DuplicateDraftError extends Error {}

/**
 * Create a draft. For initial outreach, the partial unique index guarantees that two workers (or two projects) can never
 * both hold a live initial draft for the same address. A draft without a project (a reply, or a one-off the owner asked
 * for) names its own mailbox in accountId; a reply always goes from its conversation's mailbox.
 */
export async function createDraft(
  sql: Sql,
  d: {
    workspaceId: string; projectId: string | null; contactId: string | null; kind: DraftKind; accountId?: string | null;
    to: string; subject: string; body: string; attachments: { version_id: string; filename: string; mime_type: string; sha256: string }[];
    validation: Validation; rationale?: string; supportingClaimIds?: string[]; promptVersion?: number; generatedBy: "ai" | "user"; replyToThreadId?: string | null; introForContactId?: string | null;
  },
) {
  await assertOutreachAllowed(sql, { workspaceId: d.workspaceId, projectId: d.projectId, email: d.to, contactId: d.contactId });
  try {
    return await sql.begin(async (tx) => {
      const [draft] = await tx`insert into email_drafts (workspace_id, project_id, contact_id, kind, status, recipient_email_normalized, reply_to_thread_id, intro_for_contact_id, account_id)
        values (${d.workspaceId}, ${d.projectId}, ${d.contactId}, ${d.kind}, 'pending_approval', ${normalizeEmail(d.to)}, ${d.replyToThreadId ?? null}, ${d.introForContactId ?? null}, ${d.accountId ?? null}) returning id`;
      const hash = contentHash({ to: d.to, subject: d.subject, body: d.body, attachmentShas: d.attachments.map((a) => a.sha256), attachmentNames: d.attachments.map((a) => a.filename) });
      const [v] = await tx`insert into draft_versions (draft_id, version, to_email, subject, body_text, content_hash, validation, rationale, supporting_claim_ids, prompt_version, generated_by)
        values (${draft.id}, 1, ${d.to}, ${d.subject}, ${d.body}, ${hash}, ${tx.json(d.validation as never)}, ${d.rationale ?? null},
          ${d.supportingClaimIds ?? []}, ${d.promptVersion ?? null}, ${d.generatedBy}) returning id`;
      for (const a of d.attachments) {
        await tx`insert into draft_attachments (draft_version_id, document_version_id, filename, mime_type, sha256)
          values (${v.id}, ${a.version_id}, ${a.filename}, ${a.mime_type}, ${a.sha256})`;
      }
      await emitEvent(tx, { workspaceId: d.workspaceId, projectId: d.projectId, type: "draft.created", message: d.projectId ? `Personalized ${d.kind.replace("_", "-")} draft created for ${d.to}` : `Email to ${d.to} written, waiting for your OK`, metadata: { draftId: draft.id, validation_passed: d.validation.passed } });
      return { draftId: draft.id as string, versionId: v.id as string };
    });
  } catch (e) {
    if ((e as { code?: string }).code === "23505" && String((e as Error).message).includes("email_drafts_one_initial_per_recipient")) {
      throw new DuplicateDraftError(`A live initial draft for ${d.to} already exists.`);
    }
    throw e;
  }
}

export async function getDraft(sql: Db, workspaceId: string, draftId: string) {
  const [d] = await sql`select d.*, p.title as project_title, coalesce(p.email_config, jsonb_strip_nulls(jsonb_build_object('account_id', d.account_id))) as email_config, c.full_name as contact_name, o.name as organization
    from email_drafts d left join projects p on p.id = d.project_id left join contacts c on c.id = d.contact_id left join organizations o on o.id = c.organization_id
    where d.id = ${draftId} and d.workspace_id = ${workspaceId}`;
  if (!d) throw new Error("Draft not found");
  const versions = await sql`select * from draft_versions where draft_id = ${draftId} order by version desc`;
  const current = versions.find((v) => v.version === d.current_version)!;
  const attachments = await sql`select * from draft_attachments where draft_version_id = ${current.id}`;
  const approvals = await sql`select * from email_approvals where draft_id = ${draftId} order by created_at desc`;
  // The sources this version rests on. An empty list means it rests on none; only a version from before this was
  // recorded (null) falls back to what was found about the person.
  const claims = current.supporting_claim_ids?.length
    ? await sql`select * from research_claims where id in ${sql(current.supporting_claim_ids)} and workspace_id = ${workspaceId}`
    : current.supporting_claim_ids == null && d.contact_id && d.project_id ? await sql`select * from research_claims where contact_id = ${d.contact_id} and project_id = ${d.project_id} and workspace_id = ${workspaceId} order by retrieved_at desc limit 20` : [];
  const outbox = await sql`select * from outbox_jobs where draft_id = ${draftId} order by created_at desc`;
  return { draft: d, current, versions, attachments, approvals, claims, outbox };
}

/**
 * The emails list (newest first, a steady order while reviewing), without the bodies: the list shows who and which
 * project; the open email is read on its own. At most `limit` (300). `countDrafts` gives the total.
 */
export async function listDrafts(sql: Db, workspaceId: string, opts: { projectId?: string; status?: string[]; limit?: number } = {}) {
  return sql`select d.*, v.subject, v.to_email, v.validation, v.created_at as version_created_at, p.title as project_title,
      c.full_name as contact_name, o.name as organization,
      (select count(*)::int from draft_attachments a where a.draft_version_id = v.id) as attachment_count
    from email_drafts d join draft_versions v on v.draft_id = d.id and v.version = d.current_version
    left join projects p on p.id = d.project_id left join contacts c on c.id = d.contact_id left join organizations o on o.id = c.organization_id
    where d.workspace_id = ${workspaceId}
      ${opts.projectId ? sql`and d.project_id = ${opts.projectId}` : sql``}
      ${opts.status?.length ? sql`and d.status in ${sql(opts.status)}` : sql``}
    order by d.created_at desc, d.id limit ${Math.min(300, Math.max(1, Math.round(opts.limit ?? 300)))}`;
}

export async function countDrafts(sql: Db, workspaceId: string, opts: { projectId?: string; status?: string[] } = {}) {
  const [r] = await sql<{ n: number }[]>`select count(*)::int as n from email_drafts d where d.workspace_id = ${workspaceId}
    ${opts.projectId ? sql`and d.project_id = ${opts.projectId}` : sql``} ${opts.status?.length ? sql`and d.status in ${sql(opts.status)}` : sql``}`;
  return r.n;
}

/** Approve the CURRENT immutable version. Approval is bound to its content hash. */
export async function approveDraft(sql: Sql, workspaceId: string, userId: string, draftId: string, expectedVersion: number) {
  return sql.begin(async (tx) => {
    const [d] = await tx`select * from email_drafts where id = ${draftId} and workspace_id = ${workspaceId} for update`;
    if (!d) throw new Error("Draft not found");
    if (d.current_version !== expectedVersion) throw new Error("The draft changed since you reviewed it. Review the latest version.");
    assertTransition("draft", DraftTransitions, d.status, "approved");
    const [v] = await tx`select * from draft_versions where draft_id = ${draftId} and version = ${d.current_version}`;
    const atts = await tx`select document_version_id from draft_attachments where draft_version_id = ${v.id}`;
    const problems = await verifyAttachments(tx, atts);
    if (problems.length) throw new Error(`Attachment problem: ${problems.join("; ")}`);
    const validation = v.validation as Validation;
    if (!validation?.passed) throw new Error("This version failed validation and cannot be approved. Edit or regenerate it.");
    await tx`insert into email_approvals (draft_id, draft_version_id, content_hash, approved_by) values (${draftId}, ${v.id}, ${v.content_hash}, ${userId})`;
    await tx`update email_drafts set status = 'approved', updated_at = now() where id = ${draftId}`;
    if (d.contact_id) await tx`update project_contacts set status = 'approved', updated_at = now() where project_id = ${d.project_id} and contact_id = ${d.contact_id} and status in ('drafted','qualified')`;
    await emitEvent(tx, { workspaceId, projectId: d.project_id, type: "draft.approved", message: `Draft to ${v.to_email} approved (v${v.version})`, metadata: { draftId } });
    await audit(tx, { workspaceId, userId, action: "draft.approved", entity: "draft", entityId: draftId, metadata: { version: v.version, hash: v.content_hash } });
  });
}

/** retire: also remove Atlas's own unchanged Gmail copy of it (the default). Clearing emails in bulk leaves Gmail alone. */
export async function rejectDraft(sql: Sql, workspaceId: string, userId: string | null, draftId: string, reason: string, opts: { retire?: boolean } = {}) {
  await sql.begin(async (tx) => {
    const [d] = await tx`select * from email_drafts where id = ${draftId} and workspace_id = ${workspaceId} for update`;
    if (!d) throw new Error("Draft not found");
    assertTransition("draft", DraftTransitions, d.status, "rejected");
    await tx`update email_drafts set status = 'rejected', rejection_reason = ${reason || null}, updated_at = now() where id = ${draftId}`;
    await tx`update email_approvals set revoked_at = now() where draft_id = ${draftId} and revoked_at is null`;
    if (d.contact_id) await tx`update project_contacts set status = 'skipped', next_action = 'Draft rejected' where project_id = ${d.project_id} and contact_id = ${d.contact_id}`;
    if (opts.retire !== false) await enqueue(tx, { workspaceId, projectId: d.project_id, type: "draft.retire", payload: { draftId }, idempotencyKey: `retire-reject:${draftId}:${d.current_version}`, priority: 40 });
    await emitEvent(tx, { workspaceId, projectId: d.project_id, type: "draft.rejected", message: `Draft rejected${reason ? `: ${reason}` : ""}`, metadata: { draftId } });
    await audit(tx, { workspaceId, userId, action: "draft.rejected", entity: "draft", entityId: draftId });
  });
}

/**
 * Store a new version (user edit or AI regeneration). Any approval of an earlier version is revoked,
 * and the draft returns to pending_approval.
 */
export async function addDraftVersion(sql: Sql, workspaceId: string, draftId: string, v: { subject: string; body: string; generatedBy: "ai" | "user"; validation: Validation; rationale?: string; promptVersion?: number;
  /** The version this one was made from. If the email has moved on since (another edit or rewrite), nothing is saved. */
  baseVersion?: number;
  /** The files this version carries, as document versions in this workspace. Left out, the current version's files stay. */
  attachmentVersionIds?: string[] }) {
  return sql.begin(async (tx) => {
    const [d] = await tx`select * from email_drafts where id = ${draftId} and workspace_id = ${workspaceId} for update`;
    if (!d) throw new Error("Draft not found");
    if (v.baseVersion !== undefined && d.current_version !== v.baseVersion) throw new StaleVersionError(d.current_version);
    if (!["pending_approval", "approved", "rejected", "failed"].includes(d.status)) throw new Error(`Cannot edit a draft that is ${d.status}.`);
    const [cur] = await tx`select * from draft_versions where draft_id = ${draftId} and version = ${d.current_version}`;
    await assertOutreachAllowed(tx, { workspaceId, projectId: d.project_id, email: cur.to_email, contactId: d.contact_id });
    let atts = await tx`select * from draft_attachments where draft_version_id = ${cur.id}`;
    if (v.attachmentVersionIds) {
      const ids = [...new Set(v.attachmentVersionIds)];
      atts = await tx`select dv.id as document_version_id, dv.filename, dv.mime_type, dv.sha256 from document_versions dv join documents doc on doc.id = dv.document_id
        where dv.id = any(${ids}::uuid[]) and doc.workspace_id = ${workspaceId}`;
      if (atts.length !== ids.length) throw new Error("One of those files isn't in your Library any more.");
    }
    const hash = contentHash({ to: cur.to_email, subject: v.subject, body: v.body, attachmentShas: atts.map((a) => a.sha256), attachmentNames: atts.map((a) => a.filename) });
    const next = d.current_version + 1;
    // The new text's evidence, worked out again: a claim the rewrite or edit dropped is no longer listed, one it added is.
    const pool = await tx<{ id: string; claim: string; source_title: string | null }[]>`select id, claim, source_title from research_claims where workspace_id = ${workspaceId}
      and (id = any(${cur.supporting_claim_ids ?? []}::uuid[]) or (${d.contact_id}::uuid is not null and contact_id = ${d.contact_id} and project_id = ${d.project_id} and verification_status = 'verified'))`;
    const evidence = claimsUsed({ to: cur.to_email, subject: v.subject, body: v.body }, pool).map((c) => c.id);
    const [nv] = await tx`insert into draft_versions (draft_id, version, to_email, subject, body_text, content_hash, validation, rationale, supporting_claim_ids, prompt_version, generated_by)
      values (${draftId}, ${next}, ${cur.to_email}, ${v.subject}, ${v.body}, ${hash}, ${tx.json(v.validation as never)}, ${v.rationale ?? cur.rationale},
        ${evidence}, ${v.promptVersion ?? cur.prompt_version}, ${v.generatedBy}) returning id`;
    for (const a of atts) {
      await tx`insert into draft_attachments (draft_version_id, document_version_id, filename, mime_type, sha256) values (${nv.id}, ${a.document_version_id}, ${a.filename}, ${a.mime_type}, ${a.sha256})`;
    }
    await tx`update email_approvals set revoked_at = now() where draft_id = ${draftId} and revoked_at is null`;
    await tx`update email_drafts set current_version = ${next}, status = 'pending_approval', updated_at = now() where id = ${draftId}`;
    // Keep the mailbox in step: save the new version as a Gmail draft (retiring the old one) if one existed.
    const [pd] = await tx`select email_account_id from outbox_jobs where draft_id = ${draftId} and action = 'provider_draft' and status = 'succeeded' and mailbox_state = 'active' limit 1`;
    if (pd) {
      const [o] = await tx`insert into outbox_jobs (workspace_id, draft_id, draft_version_id, email_account_id, action, idempotency_key, rfc_message_id)
        values (${workspaceId}, ${draftId}, ${nv.id}, ${pd.email_account_id}, 'provider_draft', ${`pdraft:${nv.id}:${pd.email_account_id}`}, ${newRfcMessageId("d" + String(nv.id).replace(/-/g, ""))})
        on conflict (idempotency_key) do nothing returning id`;
      if (o) await enqueue(tx, { workspaceId, projectId: d.project_id, type: "outbox.process", payload: { outboxId: o.id }, priority: 20, idempotencyKey: `outbox:${o.id}` });
    }
    await emitEvent(tx, { workspaceId, projectId: d.project_id, type: "draft.revised", message: `Draft revised to v${next} by ${v.generatedBy === "ai" ? "agent" : "you"}; approval reset`, metadata: { draftId } });
    return next;
  });
}

/** The latest non-revoked approval must match the current version's content hash exactly. */
/** A change was made from a version that is no longer the current one. */
export class StaleVersionError extends Error {
  constructor(public current: number) { super("This email changed while you were working on it. Your change wasn't saved over the newer version."); }
}

export async function getValidApproval(sql: Db, draftId: string) {
  const [r] = await sql`select a.*, v.content_hash as current_hash from email_drafts d
    join draft_versions v on v.draft_id = d.id and v.version = d.current_version
    join email_approvals a on a.draft_id = d.id and a.draft_version_id = v.id and a.revoked_at is null
    where d.id = ${draftId} order by a.created_at desc limit 1`;
  if (!r || r.content_hash !== r.current_hash) return null;
  return r;
}
