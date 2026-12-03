import type { Sql } from "../db/client";
import { projectScope, runAI } from "../ai/gate";
import { getProvider } from "../ai/registry";
import { LessonSchemaJson, LessonZ } from "../ai/schemas";
import { getDraft } from "../domain/drafts";
import { getProject } from "../domain/projects";
import { SECURITY_POLICY } from "../domain/prompt";
import type { StepDeps } from "./goal-loop";

/**
 * The owner rewrote an AI draft before approving it. Ask what that says about how they like to write, and if it is a
 * general habit, PROPOSE it as a preference in the project's Ask Atlas conversation. Nothing is remembered until they say yes.
 */
export async function learnFromEdit(sql: Sql, workspaceId: string, draftId: string, deps: StepDeps = {}) {
  const d = await getDraft(sql, workspaceId, draftId);
  if (d.current.generated_by !== "user") return;
  const ai = d.versions.find((v) => v.generated_by === "ai" && v.version < d.current.version);
  if (!ai || ai.body_text.trim() === d.current.body_text.trim()) return;
  const project = await getProject(sql, workspaceId, d.draft.project_id);
  const provider = deps.provider ?? (await getProvider(sql, workspaceId, project.execution_config.provider));
  const r = await runAI(sql, provider, projectScope(project), {
    instructions: `${SECURITY_POLICY}

The user edited an email you drafted, then approved their version. Compare the two. Decide whether the edit shows a general habit in how they write (length, tone, openings, sign-offs, things they cut every time), or was only about this one email (fixing a fact, a name, a detail about this recipient).
- If it is a general habit, state it as one short rule in plain words, the way they might say it ("Keep it under 120 words", "No 'I hope this finds you well'"). Never include facts about them or the recipient.
- If it is specific to this email, or you cannot tell, return null. Guessing a preference from one small edit is worse than returning null.`,
    input: `## YOUR DRAFT\n${ai.body_text}\n\n## WHAT THEY APPROVED\n${d.current.body_text}`,
    schema: LessonSchemaJson, schemaName: "edit_lesson", model: project.execution_config.model || undefined, reasoningEffort: "low", webSearch: false,
  });
  const lesson = LessonZ.parse(r.output);
  const rule = lesson.preference?.trim();
  if (!rule) return;
  const [known] = await sql`select 1 from profile_facts where workspace_id = ${workspaceId} and kind = 'preference' and lower(value) = lower(${rule})`;
  if (known) return;
  await sql.begin(async (tx) => {
    const [m] = await tx`insert into agent_messages (workspace_id, project_id, role, content, context)
      values (${workspaceId}, ${project.id}, 'agent', ${`You changed my draft to ${d.draft.contact_name ?? d.current.to_email} before approving it. Should I write that way from now on?`}, ${tx.json({ draftId })}) returning id`;
    await tx`insert into assistant_actions (workspace_id, project_id, message_id, type, args, summary)
      values (${workspaceId}, ${project.id}, ${m.id}, 'remember_preference', ${tx.json({ type: "remember_preference", target_id: null, text: rule, scope: "everywhere", explicit: false })}, ${`Remember: ${rule.slice(0, 140)} (for everything)`})`;
  });
}

/**
 * The owner rejected a draft and said why. Their reason, in their own words, is offered as a rule for the rest of that
 * project. A proposal in the project's Ask Atlas conversation: nothing changes until they say yes.
 */
export async function proposeFromRejection(sql: Sql, workspaceId: string, draftId: string, reason: string) {
  const why = reason.trim();
  if (why.length < 8 || why.length > 600) return false; // "no" or "bad" is not a rule; an essay is not one either
  const d = await getDraft(sql, workspaceId, draftId);
  const project = await getProject(sql, workspaceId, d.draft.project_id);
  const [known] = await sql`select 1 from profile_facts where workspace_id = ${workspaceId} and project_id = ${project.id} and kind = 'instruction' and lower(value) = lower(${why})`;
  if (known) return false;
  await sql.begin(async (tx) => {
    const [m] = await tx`insert into agent_messages (workspace_id, project_id, role, content, context)
      values (${workspaceId}, ${project.id}, 'agent', ${`You rejected the email to ${d.draft.contact_name ?? d.current.to_email}. Should I follow your reason for the other emails in this project?`}, ${tx.json({ draftId })}) returning id`;
    await tx`insert into assistant_actions (workspace_id, project_id, message_id, type, args, summary)
      values (${workspaceId}, ${project.id}, ${m.id}, 'update_instructions', ${tx.json({ type: "update_instructions", target_id: null, text: why, scope: "project", explicit: false })}, ${`New instruction: ${why} (for “${project.title}” only)`})`;
  });
  return true;
}
