"use server";

import { timingSafeEqual } from "node:crypto";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import * as core from "@atlas/core";
import { db } from "@atlas/core";
import { requireSession, SESSION_COOKIE } from "@/lib/session";

export type ActionState = { ok?: string; error?: string; at?: number } | null;
const done = (ok: string): ActionState => ({ ok, at: Date.now() });
const fail = (e: unknown): ActionState => ({ error: e instanceof z.ZodError ? e.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") : (e as Error).message, at: Date.now() });
const s = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();

async function guarded(fn: (ctx: core.SessionContext) => Promise<ActionState | void>, paths: string[] = ["/"]): Promise<ActionState> {
  const ctx = await requireSession();
  try {
    const r = await fn(ctx);
    paths.forEach((p) => revalidatePath(p, "layout"));
    return r ?? done("Saved");
  } catch (e) {
    if ((e as { digest?: string })?.digest?.startsWith("NEXT_REDIRECT")) throw e;
    return fail(e);
  }
}

// ───────────── auth ─────────────
async function setCookie(token: string) {
  (await cookies()).set(SESSION_COOKIE, token, { httpOnly: true, sameSite: "lax", secure: core.config.appUrl.startsWith("https:"), path: "/", maxAge: core.SESSION_TTL_DAYS * 86400 });
}

export async function setupAction(_: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const expected = core.config.setupToken;
    if (core.config.isHosted && !expected) throw new Error("Setup is locked. Set ATLAS_SETUP_TOKEN on the server first.");
    if (expected) {
      const a = Buffer.from(s(fd, "setupToken")), b = Buffer.from(expected);
      if (a.length !== b.length || !timingSafeEqual(a, b)) throw new Error("Wrong setup code.");
    }
    const email = z.string().email().parse(s(fd, "email"));
    if (s(fd, "password") !== s(fd, "confirm")) throw new Error("Passwords do not match.");
    await core.createOwner(db(), { email, password: s(fd, "password"), name: s(fd, "name") || undefined, workspaceName: s(fd, "workspace") || undefined });
    const token = await core.login(db(), email, s(fd, "password"));
    await setCookie(token!);
  } catch (e) {
    return fail(e);
  }
  redirect("/settings");
}

export async function loginAction(_: ActionState, fd: FormData): Promise<ActionState> {
  let token: string | null;
  try {
    token = await core.login(db(), s(fd, "email").toLowerCase(), s(fd, "password"));
  } catch (e) {
    if (e instanceof core.TooManyAttemptsError) return { error: e.message };
    throw e;
  }
  if (!token) return { error: "Incorrect email or password." };
  await setCookie(token);
  redirect("/");
}

export async function logoutAction() {
  const jar = await cookies();
  const t = jar.get(SESSION_COOKIE)?.value;
  if (t) await core.logout(db(), t);
  jar.delete(SESSION_COOKIE);
  redirect("/login");
}

// ───────────── projects ─────────────
export async function createProjectAction(input: core.ProjectInput & { start?: boolean }): Promise<{ id?: string; error?: string }> {
  const ctx = await requireSession();
  try {
    // A project can be saved unfinished (PR #3). Only starting it needs the pieces that the work itself needs.
    const normalized = core.normalizeProjectBrief(input);
    const drafts = (normalized.workflow ?? "outreach") === "outreach" && normalized.execution_config?.mode !== "research_only";
    if (input.start) {
      if (!normalized.objective?.trim() && !normalized.master_prompt?.trim()) throw new Error("Describe what you want Atlas to do before starting.");
      if (drafts && !normalized.email_config?.account_id) throw new Error("Choose an email account before starting outreach.");
      if (normalized.execution_config?.provider === "openai_api" && !(Number(normalized.execution_config.budget_usd) > 0)) throw new Error("Set a spending limit before starting paid AI.");
    }
    const id = await core.createProject(db(), ctx.workspaceId, ctx.userId, normalized);
    if (input.start) await core.startProject(db(), ctx.workspaceId, id);
    revalidatePath("/", "layout");
    return { id };
  } catch (e) {
    return { error: fail(e)!.error };
  }
}

/** The user's own tracking state for a Research / Opportunities result. */
export async function bulkResultStatusAction(_: ActionState, fd: FormData) {
  return guarded(async (ctx) => {
    const status = z.enum(["new", "interested", "applied", "dismissed"]).parse(s(fd, "status"));
    const n = await core.markResults(db(), ctx.workspaceId, fd.getAll("ids").map(String), status);
    if (!n) throw new Error("Tick at least one result first.");
    return done(`${n} marked ${status}`);
  });
}
export async function resultStatusAction(_: ActionState, fd: FormData) {
  return guarded(async (ctx) => {
    const status = z.enum(["new", "interested", "applied", "dismissed"]).parse(s(fd, "status"));
    const r = await db()`update research_items set user_status = ${status} where id = ${s(fd, "itemId")} and workspace_id = ${ctx.workspaceId} and kind in ('finding','opportunity') returning id`;
    if (!r.length) throw new Error("Result not found");
    return done(status === "dismissed" ? "Dismissed" : "Saved");
  });
}

export async function updateProjectAction(_: ActionState, fd: FormData) {
  return guarded(async (ctx) => {
    const id = s(fd, "projectId");
    const json = JSON.parse(s(fd, "patch") || "{}");
    await core.updateProject(db(), ctx.workspaceId, id, json);
    await core.emitEvent(db(), { workspaceId: ctx.workspaceId, projectId: id, type: "project.updated", message: "Project settings updated" });
    return done("Settings saved");
  });
}

export async function monitorAction(_: ActionState, fd: FormData) {
  return guarded(async (ctx) => {
    const every = s(fd, "every");
    const id = s(fd, "projectId");
    await core.setMonitor(db(), ctx.workspaceId, id, every === "daily" || every === "weekly" ? every : null);
    await core.audit(db(), { workspaceId: ctx.workspaceId, userId: ctx.userId, action: "project.monitor", entity: "project", entityId: id, metadata: { every: every || null } });
    return done(every ? `Atlas will check again ${every === "daily" ? "every day" : "every week"}` : "Scheduled checks are off");
  });
}

export async function savePromptAction(_: ActionState, fd: FormData) {
  return guarded(async (ctx) => {
    const v = await core.savePromptVersion(db(), ctx.workspaceId, s(fd, "projectId"), String(fd.get("content") ?? ""), s(fd, "note") || undefined);
    return done(`Saved as version ${v}`);
  });
}

export async function savePromptTemplateAction(_: ActionState, fd: FormData) {
  return guarded(async (ctx) => {
    await db()`insert into prompt_templates (workspace_id, name, content) values (${ctx.workspaceId}, ${s(fd, "name") || "Untitled template"}, ${String(fd.get("content") ?? "")})`;
    return done("Saved as reusable template");
  });
}

export async function runControlAction(_: ActionState, fd: FormData) {
  return guarded(async (ctx) => {
    const id = s(fd, "projectId");
    const op = s(fd, "op");
    let when: "started" | "after_reading" = "started";
    if (op === "start") when = await core.requestStart(db(), ctx.workspaceId, id);
    else if (op === "pause") await core.pauseProject(db(), ctx.workspaceId, id);
    else if (op === "cancel") await core.cancelRun(db(), ctx.workspaceId, id);
    else if (op === "archive") { await core.pauseProject(db(), ctx.workspaceId, id).catch(() => {}); await db()`update projects set status = 'archived' where id = ${id} and workspace_id = ${ctx.workspaceId}`; }
    else if (op === "unarchive") await db()`update projects set status = 'paused' where id = ${id} and workspace_id = ${ctx.workspaceId} and status = 'archived'`;
    else throw new Error("Unknown operation");
    return done(op === "start" ? (when === "started" ? "Started" : "Starts as soon as Atlas has read your request") : op === "pause" ? "Paused" : op === "cancel" ? "Stopped. Everything found so far is kept" : op === "archive" ? "Archived" : "Back in your projects");
  });
}

/** Confirmed in the browser (one dialog that says what goes); refused while one of its emails is going out. */
export async function deleteProjectAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return guarded(async (ctx) => {
    const title = await core.deleteProject(db(), ctx.workspaceId, ctx.userId, s(fd, "projectId"));
    return done(`Deleted “${title}”`);
  });
}

export async function setProjectDocumentsAction(_: ActionState, fd: FormData) {
  return guarded(async (ctx) => {
    const docs = JSON.parse(s(fd, "docs") || "[]");
    await core.setProjectDocuments(db(), ctx.workspaceId, s(fd, "projectId"), docs);
    return done("Project files updated");
  });
}

// ───────────── chat ─────────────
// ───────────── rough requests, Ask Atlas, memory ─────────────
/** One sentence in, a saved draft project out. Atlas reads it; the user starts it after seeing what Atlas understood. */
export async function createFromBriefAction(brief: string, documentIds: string[] = []): Promise<{ id?: string; error?: string }> {
  const ctx = await requireSession();
  try {
    const id = await core.createProjectFromBrief(db(), ctx.workspaceId, ctx.userId, brief, { documentIds });
    revalidatePath("/", "layout");
    return { id };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

export async function answerQuestionAction(_: ActionState, fd: FormData) {
  return guarded(async (ctx) => {
    await core.answerProjectQuestion(db(), ctx.workspaceId, s(fd, "projectId"), s(fd, "answer"));
    return done("Thanks. Atlas is reading it again");
  });
}

/** Chats the owner picked from their own ChatGPT export. Each is read for lasting facts and preferences, which wait in Memory to be checked. */
export async function importChatsAction(texts: string[]): Promise<{ error?: string }> {
  const ctx = await requireSession();
  const chats = (Array.isArray(texts) ? texts : []).filter((t) => typeof t === "string" && t.trim().length >= 40).slice(0, 5);
  if (!chats.length) return { error: "Tick at least one chat." };
  for (const t of chats) await core.enqueue(db(), { workspaceId: ctx.workspaceId, type: "memory.extract", payload: { text: t.slice(0, 60_000) }, priority: 30, maxAttempts: 2 });
  revalidatePath("/profile");
  return {};
}

export async function askAtlasAction(text: string, context: core.AssistantContext): Promise<{ id?: string; error?: string }> {
  const ctx = await requireSession();
  try {
    return { id: await core.postAssistantMessage(db(), ctx.workspaceId, text, context) };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

export async function resolveAtlasAction(actionId: string, accept: boolean): Promise<{ status?: string; error?: string }> {
  const ctx = await requireSession();
  const r = await core.resolveAssistantAction(db(), ctx.workspaceId, ctx.userId, actionId, accept);
  revalidatePath("/", "layout");
  return r ? { status: r.status, error: r.status === "failed" ? r.result ?? "That didn't work." : undefined } : { status: "already answered" };
}

/** Send / Skip under an email shown in the chat. Send approves exactly the version shown, then it goes out through the outbox. */
export async function chatEmailAction(draftId: string, version: number, op: "send" | "skip"): Promise<{ error?: string }> {
  const ctx = await requireSession();
  try {
    if (op === "send") await core.sendFromChat(db(), ctx.workspaceId, ctx.userId, String(draftId), Number(version));
    else await core.skipFromChat(db(), ctx.workspaceId, ctx.userId, String(draftId), Number(version));
    revalidatePath("/", "layout");
    return {};
  } catch (e) {
    return { error: (e as Error).message };
  }
}

export async function newChatAction(projectId: string | null): Promise<{ error?: string }> {
  const ctx = await requireSession();
  await core.startFreshConversation(db(), ctx.workspaceId, projectId && /^[0-9a-f-]{36}$/i.test(projectId) ? projectId : null);
  revalidatePath("/", "layout");
  return {};
}

export async function deleteChatAction(projectId: string | null, at: string): Promise<{ error?: string }> {
  const ctx = await requireSession();
  await core.deletePastConversation(db(), ctx.workspaceId, projectId && /^[0-9a-f-]{36}$/i.test(projectId) ? projectId : null, at);
  return {};
}

export async function renameChatAction(projectId: string | null, at: string, title: string): Promise<{ error?: string }> {
  const ctx = await requireSession();
  await core.renamePastConversation(db(), ctx.workspaceId, projectId && /^[0-9a-f-]{36}$/i.test(projectId) ? projectId : null, at, String(title ?? ""));
  return {};
}

/** Ask again after a failed answer (AI limit, Mac asleep). The message keeps its place in the conversation. */
export async function retryAtlasAction(messageId: string): Promise<{ error?: string }> {
  const ctx = await requireSession();
  // Failed, or stuck: marked as waiting while no job is queued or running for it (the worker died mid-answer). A question that
  // is being answered right now is left alone, so a second click cannot produce a second answer.
  const [m] = await db()`update agent_messages g set status = 'new', context = g.context - 'stopped' where g.id = ${messageId} and g.workspace_id = ${ctx.workspaceId} and g.role = 'user'
    and (g.status = 'failed' or (g.status in ('new', 'pending_answer') and not exists (select 1 from workflow_jobs j where j.type = 'agent.chat'
      and j.payload->>'messageId' = g.id::text and j.status in ('queued', 'running')))) returning id, project_id`;
  if (!m) return { error: "Nothing to retry." };
  await core.enqueue(db(), { workspaceId: ctx.workspaceId, projectId: m.project_id, type: "agent.chat", payload: { messageId: m.id }, priority: 5, maxAttempts: 3 });
  return {};
}

/** F13: stop an answer that is still on its way (before Atlas has replied). */
export async function stopAtlasAction(messageId: string): Promise<{ error?: string }> {
  const ctx = await requireSession();
  if (!(await core.stopAssistantMessage(db(), ctx.workspaceId, messageId))) return { error: "Atlas has already answered that." };
  return {};
}

/** Preferences, standing instructions, things never to mention, and writing examples. Facts keep using factAction. */
export async function memoryAction(_: ActionState, fd: FormData) {
  return guarded(async (ctx) => {
    const op = s(fd, "op");
    const id = s(fd, "id");
    if (op === "add") {
      const kind = z.enum(core.MEMORY_KINDS).parse(s(fd, "kind"));
      const projectId = s(fd, "projectId") || null;
      if (projectId) await core.getProject(db(), ctx.workspaceId, projectId);
      await core.remember(db(), ctx.workspaceId, { kind, text: s(fd, "text"), projectId, label: s(fd, "label") || undefined });
      return done("Saved to memory");
    }
    if (op === "extract") {
      const text = String(fd.get("text") ?? "").trim();
      if (text.length < 40) throw new Error("Paste a bit more: a chat, your saved memories, or notes.");
      if (text.length > 60_000) throw new Error("That is too much at once. Paste up to about 60,000 characters (one long chat), then the next.");
      await core.enqueue(db(), { workspaceId: ctx.workspaceId, type: "memory.extract", payload: { text }, priority: 30, maxAttempts: 2 });
      return done("Atlas is reading it on your Mac. What it finds appears here under “to check” in a minute");
    }
    if (op === "bulk") {
      const lines = s(fd, "text").split(/\r?\n/).map((l) => l.replace(/^[-•*\s]+/, "").trim()).filter((l) => l.length >= 3).slice(0, 60);
      if (!lines.length) throw new Error("Write at least one line.");
      for (const l of lines) {
        await core.remember(db(), ctx.workspaceId, { kind: "fact", text: l.slice(0, 2000), source: "pasted", status: "pending_review", isPrivate: fd.get("is_private") === "on" });
      }
      return done(`${lines.length} added. Check them above, then confirm`);
    }
    if (op === "toggle") {
      const [t] = await db()`update profile_facts set enabled = not enabled, superseded_by = null, superseded_at = null, updated_at = now() where id = ${id} and workspace_id = ${ctx.workspaceId} returning enabled`;
      if (t?.enabled) await core.supersede(db(), ctx.workspaceId, id); // turned back on: it is the current one again, the newer one steps aside
    }
    else if (op === "edit") {
      // A name Atlas made from the old text is remade from the new text, so the old wording does not live on as the item's name.
      const text = s(fd, "text");
      if (!text) throw new Error("Write something, or delete the item.");
      await db()`update profile_facts set value = ${text}, updated_at = now(),
        label = case when label = left(regexp_replace(value, '\\s+', ' ', 'g'), 80) then left(regexp_replace(${text}, '\\s+', ' ', 'g'), 80) else label end
        where id = ${id} and workspace_id = ${ctx.workspaceId}`;
    }
    else if (op === "delete") await db()`delete from profile_facts where id = ${id} and workspace_id = ${ctx.workspaceId}`;
    else throw new Error("Unknown operation");
    return done("Saved");
  });
}

export async function followUpAction(_: ActionState, fd: FormData) {
  return guarded(async (ctx) => {
    const op = s(fd, "op") === "cancel" ? "cancel" : "snooze";
    const ok = await core.adjustFollowUp(db(), ctx.workspaceId, s(fd, "projectId"), s(fd, "contactId"), op);
    if (!ok) throw new Error("There is no follow-up waiting for this person.");
    return done(op === "cancel" ? "No follow-up will be written" : "Moved back a week");
  });
}

/** Keep an email the user approved as a sample of how they write. Later emails match its voice, never its content. */
export async function saveExampleAction(_: ActionState, fd: FormData) {
  return guarded(async (ctx) => {
    const d = await core.getDraft(db(), ctx.workspaceId, s(fd, "draftId"));
    await core.remember(db(), ctx.workspaceId, { kind: "example", label: d.current.subject, text: d.current.body_text, source: `draft:${d.draft.id}` });
    return done("Saved as an example of how you write");
  });
}

// ───────────── drafts & outreach ─────────────
export async function approveDraftAction(_: ActionState, fd: FormData) {
  return guarded(async (ctx) => {
    const draftId = s(fd, "draftId");
    await core.approveDraft(db(), ctx.workspaceId, ctx.userId, draftId, Number(s(fd, "version")));
    // If the owner rewrote Atlas's draft first, ask (once per version) whether that is how they always want it.
    const [v] = await db()`select d.project_id, v.generated_by, v.version, exists (select 1 from draft_versions o where o.draft_id = d.id and o.generated_by = 'ai' and o.version < v.version) as had_ai
      from email_drafts d join draft_versions v on v.draft_id = d.id and v.version = d.current_version where d.id = ${draftId} and d.workspace_id = ${ctx.workspaceId}`;
    if (v?.generated_by === "user" && v.had_ai) await core.enqueue(db(), { workspaceId: ctx.workspaceId, projectId: v.project_id, type: "draft.learn", payload: { draftId }, idempotencyKey: `learn:${draftId}:${v.version}`, priority: 80, maxAttempts: 2 });
    return done("Approved");
  });
}
export async function rejectDraftAction(_: ActionState, fd: FormData) {
  return guarded(async (ctx) => {
    await core.rejectDraft(db(), ctx.workspaceId, ctx.userId, s(fd, "draftId"), s(fd, "reason"));
    // A reason is worth keeping: offer it (never apply it) as a rule for the rest of the project.
    const asked = await core.proposeFromRejection(db(), ctx.workspaceId, s(fd, "draftId"), s(fd, "reason")).catch(() => false); // the rejection already stands
    if (asked) return done("Rejected. Atlas asks in Ask Atlas whether to follow your reason from now on");
    return done("Rejected");
  });
}
/** The checks an email gets when the owner changes it, so an edit and a restored version are judged the same way. */
async function checkOwnerEdit(workspaceId: string, d: Awaited<ReturnType<typeof core.getDraft>>, subject: string, body: string, attachments: { document_version_id: string }[] = d.attachments as never) {
  const problems = await core.verifyAttachments(db(), attachments);
  const pubs = d.draft.contact_id ? await db()`select title from research_items where contact_id = ${d.draft.contact_id} and kind = 'publication'` : [];
  const emails = d.draft.contact_id ? await db()`select email from contact_email_addresses where contact_id = ${d.draft.contact_id} and verified` : [];
  return core.validateDraftContent({
    to: d.current.to_email, subject, body, verifiedEmails: d.draft.kind === "initial" ? emails.map((e) => e.email) : [d.current.to_email],
    requiredAttachmentCount: attachments.length, attachedCount: attachments.length, attachmentProblems: problems, referenceTitles: pubs.map((p) => p.title),
    targetLength: d.draft.email_config?.target_length, kind: d.draft.kind,
    neverMention: (await core.retrieveMemory(db(), workspaceId, { projectId: d.draft.project_id })).rules.filter((r) => r.kind === "exclusion").map((r) => r.value),
    duplicate: d.draft.kind === "initial" ? await core.checkDuplicateOutreach(db(), workspaceId, d.current.to_email, { excludeDraftId: d.draft.id }) : undefined,
  });
}
export async function editDraftAction(_: ActionState, fd: FormData) {
  return guarded(async (ctx) => {
    const d = await core.getDraft(db(), ctx.workspaceId, s(fd, "draftId"));
    const subject = s(fd, "subject");
    const body = String(fd.get("body") ?? "").replace(/\r\n?/g, "\n").trim(); // browsers post line breaks as \r\n
    const validation = await checkOwnerEdit(ctx.workspaceId, d, subject, body);
    await core.addDraftVersion(db(), ctx.workspaceId, d.draft.id, { subject, body, generatedBy: "user", validation, baseVersion: Number(s(fd, "version")) || undefined });
    return done(validation.passed ? "Saved. It needs your OK again" : "Saved, but something in it needs fixing before it can be approved (see the checks)");
  });
}
/**
 * Go back to an earlier version in one click. Nothing is overwritten: the earlier text becomes a new version, checked
 * again and waiting for the owner's OK like any edit. Refused if the email changed since the page was shown.
 */
export async function restoreVersionAction(_: ActionState, fd: FormData) {
  return guarded(async (ctx) => {
    const d = await core.getDraft(db(), ctx.workspaceId, s(fd, "draftId"));
    const from = d.versions.find((v) => v.version === Number(s(fd, "from")));
    if (!from) throw new Error("That version isn't there.");
    const validation = await checkOwnerEdit(ctx.workspaceId, d, from.subject, from.body_text);
    const version = await core.addDraftVersion(db(), ctx.workspaceId, d.draft.id, { subject: from.subject, body: from.body_text, generatedBy: "user", validation, baseVersion: Number(s(fd, "version")) || undefined });
    await core.audit(db(), { workspaceId: ctx.workspaceId, userId: ctx.userId, action: "draft.version_restored", entity: "email_draft", entityId: d.draft.id, metadata: { from: from.version, to: version } });
    return done(`Back to version ${from.version}'s text, saved as version ${version}. ${validation.passed ? "It needs your OK again" : "Something in it needs fixing before it can be approved (see the checks)"}`);
  });
}
/**
 * Change which files an email carries, from Library. The newest version of each chosen file is attached. Like any
 * change, it makes a new version that is checked again and needs the owner's OK; refused if the email moved on.
 */
export async function setAttachmentsAction(_: ActionState, fd: FormData) {
  return guarded(async (ctx) => {
    const d = await core.getDraft(db(), ctx.workspaceId, s(fd, "draftId"));
    const docs = fd.getAll("doc").map(String).filter((x) => /^[0-9a-f-]{36}$/i.test(x));
    const files = docs.length ? await db()`select v.id as document_version_id, v.filename from documents doc join document_versions v on v.document_id = doc.id and v.version = doc.current_version
      where doc.workspace_id = ${ctx.workspaceId} and doc.id = any(${docs}::uuid[])` : [];
    if (files.length !== docs.length) throw new Error("One of those files isn't in your Library any more.");
    const before = new Set(d.attachments.map((a) => a.document_version_id));
    if (files.length === before.size && files.every((f) => before.has(f.document_version_id))) return done("No change to the attachments");
    const validation = await checkOwnerEdit(ctx.workspaceId, d, d.current.subject, d.current.body_text, files as never);
    const version = await core.addDraftVersion(db(), ctx.workspaceId, d.draft.id, { subject: d.current.subject, body: d.current.body_text, generatedBy: "user", validation,
      baseVersion: Number(s(fd, "version")) || undefined, attachmentVersionIds: files.map((f) => f.document_version_id) });
    await core.audit(db(), { workspaceId: ctx.workspaceId, userId: ctx.userId, action: "draft.attachments_changed", entity: "email_draft", entityId: d.draft.id, metadata: { version, files: files.map((f) => f.filename) } });
    return done(`${files.length ? `Attached: ${files.map((f) => f.filename).join(", ")}` : "No attachments now"}. Saved as version ${version}; it needs your OK again`);
  });
}
export async function regenerateDraftAction(_: ActionState, fd: FormData) {
  return guarded(async (ctx) => {
    const d = await core.getDraft(db(), ctx.workspaceId, s(fd, "draftId"));
    await core.enqueue(db(), { workspaceId: ctx.workspaceId, projectId: d.draft.project_id, type: "draft.regenerate", payload: { draftId: d.draft.id, instructions: s(fd, "instructions"), baseVersion: Number(s(fd, "version")) || d.current.version }, priority: 5 });
    return done("Rewriting. The new version appears here in a moment");
  });
}
export async function sendDraftAction(_: ActionState, fd: FormData) {
  return guarded(async (ctx) => {
    if (s(fd, "confirm") !== "yes") throw new Error("Confirm that you want to send this email.");
    // Approves the version on screen if it isn't yet, then queues exactly that version from the mailbox shown.
    await core.sendThisVersion(db(), ctx.workspaceId, ctx.userId, s(fd, "draftId"), Number(s(fd, "version")), s(fd, "accountId") || undefined);
    return done("Sending. It shows as Sent once Gmail confirms it");
  });
}
export async function saveProviderDraftAction(_: ActionState, fd: FormData) {
  return guarded(async (ctx) => {
    const r = await core.requestProviderDraft(db(), ctx.workspaceId, s(fd, "draftId"), s(fd, "accountId"));
    return done(r ? "Saving to your Gmail drafts" : "This version is already in your Gmail drafts");
  });
}
export async function createReplyDraftAction(_: ActionState, fd: FormData) {
  return guarded(async (ctx) => {
    const threadId = s(fd, "threadId");
    const projectId = s(fd, "projectId");
    const [last] = await db()`select m.* from email_messages m where m.thread_id = ${threadId} and m.workspace_id = ${ctx.workspaceId} and m.direction = 'inbound' order by sent_at desc limit 1`;
    if (!last) throw new Error("They haven't written yet, so there is nothing to reply to");
    const body = String(fd.get("body") ?? "").replace(/\r\n?/g, "\n").trim(); // browsers post line breaks as \r\n
    const subject = last.subject?.toLowerCase().startsWith("re:") ? last.subject : `Re: ${last.subject ?? ""}`;
    const dest = core.replyRecipient(last as { from_email: string; reply_to_email: string | null });
    const validation = core.validateDraftContent({ to: dest.to, subject, body, verifiedEmails: [dest.to], requiredAttachmentCount: 0, attachedCount: 0, attachmentProblems: [], referenceTitles: [], targetLength: "20-400 words", kind: "reply",
      neverMention: (await core.retrieveMemory(db(), ctx.workspaceId, { projectId: projectId || null })).rules.filter((r) => r.kind === "exclusion").map((r) => r.value) });
    if (dest.check) validation.checks.push(dest.check);
    const [c] = await db()`select contact_id from contact_email_addresses where workspace_id = ${ctx.workspaceId} and email_normalized = ${core.normalizeEmail(last.from_email)}`;
    // A conversation in no project gets a standalone reply: same mailbox, same approval, no project made up for it.
    const [t] = await db()`select account_id from email_threads where id = ${threadId} and workspace_id = ${ctx.workspaceId}`;
    await core.createDraft(db(), { workspaceId: ctx.workspaceId, projectId: projectId || null, contactId: c?.contact_id ?? null, kind: "reply", to: dest.to, subject, body, attachments: [], validation, generatedBy: "user", replyToThreadId: threadId, accountId: projectId ? null : t?.account_id ?? null });
    return done("Saved. It waits for your OK in Inbox, Emails to approve");
  });
}

// ───────────── contacts & inbox ─────────────
export async function suppressContactAction(_: ActionState, fd: FormData) {
  return guarded(async (ctx) => {
    await core.suppressEmail(db(), ctx.workspaceId, s(fd, "email"), s(fd, "reason") || "Marked do-not-contact by user");
    return done("Marked as do not contact");
  });
}
export async function markEmailVerifiedAction(_: ActionState, fd: FormData) {
  return guarded(async (ctx) => {
    const r = await db()`update contact_email_addresses set verified = true, source_url = coalesce(nullif(${s(fd, "sourceUrl")}, ''), source_url)
      where workspace_id = ${ctx.workspaceId} and email_normalized = ${core.normalizeEmail(s(fd, "email"))} returning contact_id`;
    if (!r.length) throw new Error("Address not found");
    await core.audit(db(), { workspaceId: ctx.workspaceId, userId: ctx.userId, action: "contact.email_manually_verified", entity: "contact", entityId: r[0].contact_id });
    return done("Email marked as verified by you");
  });
}
export async function giveEmailAction(_: ActionState, fd: FormData) {
  return guarded(async (ctx) => {
    const name = await core.giveContactEmail(db(), ctx.workspaceId, s(fd, "projectId"), s(fd, "contactId"), s(fd, "email"));
    await core.audit(db(), { workspaceId: ctx.workspaceId, userId: ctx.userId, action: "contact.email_given_by_owner", entity: "contact", entityId: s(fd, "contactId") });
    return done(`Saved. Atlas writes ${name}'s email the next time this project runs`);
  });
}
/** Ask someone the owner knows for an intro: Atlas writes the email; it waits for approval like any other. */
export async function introAction(_: ActionState, fd: FormData) {
  return guarded(async (ctx) => {
    const targetId = s(fd, "contactId"), connectorId = s(fd, "connectorId"), projectId = s(fd, "projectId");
    const [ok] = await db()`select 1 from project_contacts pc join projects p on p.id = pc.project_id where pc.project_id = ${projectId} and pc.contact_id = ${targetId} and p.workspace_id = ${ctx.workspaceId}`;
    if (!ok || !(await core.warmPaths(db(), ctx.workspaceId, targetId)).some((w) => w.contactId === connectorId)) throw new Error("Atlas no longer sees a link between these two people.");
    await core.enqueue(db(), { workspaceId: ctx.workspaceId, projectId, type: "intro.draft", payload: { targetId, connectorId }, idempotencyKey: `intro:${targetId}:${connectorId}:${new Date().toISOString().slice(0, 10)}`, priority: 10, maxAttempts: 2 });
    await core.audit(db(), { workspaceId: ctx.workspaceId, userId: ctx.userId, action: "contact.intro_requested", entity: "contact", entityId: targetId });
    return done("Writing it. It shows in Inbox for your OK");
  });
}
/** Make (or remake) the short brief for one conversation. */
export async function briefAction(_: ActionState, fd: FormData) {
  return guarded(async (ctx) => {
    const threadId = s(fd, "threadId");
    const [t] = await db()`select id from email_threads where id = ${threadId} and workspace_id = ${ctx.workspaceId}`;
    if (!t) throw new Error("Conversation not found");
    await core.enqueue(db(), { workspaceId: ctx.workspaceId, type: "brief.prepare", payload: { threadId }, idempotencyKey: `brief:${threadId}:${Date.now()}`, priority: 10, maxAttempts: 2 });
    return done("Writing your brief. It appears here in a minute");
  });
}
/** The "what gets answers" card: take its rule, or wave it off. Either way it is not shown again. */
export async function insightAction(_: ActionState, fd: FormData) {
  return guarded(async (ctx) => {
    const insight = await core.replyInsight(db(), ctx.workspaceId);
    if (!insight || insight.key !== s(fd, "key")) throw new Error("That suggestion has changed. Reload the page.");
    const id = await core.remember(db(), ctx.workspaceId, { kind: "preference", text: insight.rule, source: "reply_numbers" });
    if (s(fd, "op") === "dismiss") await db()`update profile_facts set enabled = false where id = ${id} and workspace_id = ${ctx.workspaceId}`;
    await core.audit(db(), { workspaceId: ctx.workspaceId, userId: ctx.userId, action: s(fd, "op") === "dismiss" ? "memory.suggestion_dismissed" : "memory.suggestion_taken", entity: "profile_fact", entityId: id });
    return done(s(fd, "op") === "dismiss" ? "OK" : "Saved. Atlas writes that way from now on");
  });
}
export async function mergeContactsAction(_: ActionState, fd: FormData) {
  return guarded(async (ctx) => {
    await core.mergeContacts(db(), ctx.workspaceId, s(fd, "into"), s(fd, "from"));
    return done("Contacts merged");
  });
}
export async function updateContactNoteAction(_: ActionState, fd: FormData) {
  return guarded(async (ctx) => {
    const remind = s(fd, "remindOn") || null;
    if (remind && !core.isCalendarDate(remind)) throw new Error("That reminder date isn't a real day.");
    await db()`update project_contacts pc set notes = ${s(fd, "notes") || null}, next_action = ${s(fd, "nextAction") || null}, remind_on = ${remind}, updated_at = now()
      from projects p where p.id = pc.project_id and p.workspace_id = ${ctx.workspaceId} and pc.project_id = ${s(fd, "projectId")} and pc.contact_id = ${s(fd, "contactId")}`;
    return done("Saved");
  });
}
export async function assignThreadAction(_: ActionState, fd: FormData) {
  return guarded(async (ctx) => {
    await core.assignThread(db(), ctx.workspaceId, s(fd, "threadId"), fd.getAll("projectIds").map(String).filter(Boolean));
    return done("Conversation assigned");
  });
}
export async function markThreadReadAction(_: ActionState, fd: FormData) {
  return guarded(async (ctx) => {
    await db()`update email_messages set is_unread = false where thread_id = ${s(fd, "threadId")} and workspace_id = ${ctx.workspaceId}`;
    return done("Marked read");
  });
}

/** "Done" on a conversation: it stops waiting on the owner until someone writes again. */
export async function threadDoneAction(_: ActionState, fd: FormData) {
  return guarded(async (ctx) => {
    const on = s(fd, "op") !== "undo";
    await core.markThreadDone(db(), ctx.workspaceId, s(fd, "threadId"), on);
    return done(on ? "Marked done" : "Back in your list");
  });
}

/** "Later" on a conversation: out of the list now, back on Home on that day (or sooner if they write). */
export async function threadLaterAction(_: ActionState, fd: FormData) {
  return guarded(async (ctx) => {
    const days = s(fd, "op") === "week" ? 7 : 1;
    await core.snoozeThread(db(), ctx.workspaceId, s(fd, "threadId"), days);
    return done(days === 7 ? "Back next week" : "Back tomorrow");
  });
}

// ───────────── files & profile ─────────────
/** A reminder on Home: done (a repeating one comes back), or later. */
export async function reminderAction(_: ActionState, fd: FormData) {
  return guarded(async (ctx) => {
    const id = s(fd, "id");
    const op = s(fd, "op");
    if (op === "done") { await core.completeReminder(db(), ctx.workspaceId, id); return done("Done"); }
    const days = op === "snooze_week" ? 7 : 1;
    const until = new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
    await core.snoozeReminder(db(), ctx.workspaceId, id, until);
    return done(days === 7 ? "Back next week" : "Back tomorrow");
  });
}

export async function documentAction(_: ActionState, fd: FormData) {
  return guarded(async (ctx) => {
    const id = s(fd, "documentId");
    const op = s(fd, "op");
    const [d] = await db()`select id from documents where id = ${id} and workspace_id = ${ctx.workspaceId}`;
    if (!d) throw new Error("Not found");
    if (op === "default_resume" || op === "default_cv") {
      const col = op === "default_resume" ? "is_default_resume" : "is_default_cv";
      await db().begin(async (tx) => {
        await tx`update documents set ${tx(col)} = false where workspace_id = ${ctx.workspaceId}`;
        await tx`update documents set ${tx(col)} = true where id = ${id}`;
      });
      return done("Default updated");
    }
    if (op === "meta") {
      await db()`update documents set title = ${s(fd, "title")}, category = ${s(fd, "category") || "other"}, tags = ${s(fd, "tags").split(",").map((t) => t.trim()).filter(Boolean)}, updated_at = now() where id = ${id}`;
      return done("Saved");
    }
    if (op === "delete") {
      const [used] = await db()`select count(*)::int as n from draft_attachments a join document_versions v on v.id = a.document_version_id where v.document_id = ${id}`;
      if (used.n) throw new Error("This file is attached to drafts or sent messages and is kept for the record. Remove it from projects instead.");
      const versions = await db()`select storage_key from document_versions where document_id = ${id}`;
      await db()`delete from profile_facts where workspace_id = ${ctx.workspaceId} and provenance = ${"resume:" + id} and status = 'pending_review'`;
      await db()`delete from documents where id = ${id}`;
      for (const v of versions) await core.storage().remove(v.storage_key);
      return done("Deleted");
    }
    if (op === "import_profile") {
      const n = await core.importDocumentFacts(db(), ctx.workspaceId, id);
      return done(`Found ${n} facts. Check them in Library, Memory`);
    }
    if (op === "private" || op === "not_private") {
      const r = await core.setDocumentPrivate(db(), ctx.workspaceId, id, op === "private");
      await core.audit(db(), { workspaceId: ctx.workspaceId, userId: ctx.userId, action: op === "private" ? "document.private" : "document.not_private", entity: "document", entityId: id });
      return done(op === "private" ? `Private. Atlas won't read it anywhere${r.hidden ? `; ${r.hidden} facts from it are now private too` : ""}. It can still be attached.` : "Atlas can read it again.");
    }
    throw new Error("Unknown operation");
  });
}

export async function updateProfileAction(_: ActionState, fd: FormData) {
  return guarded(async (ctx) => {
    await core.updateProfile(db(), ctx.workspaceId, { full_name: s(fd, "full_name"), headline: s(fd, "headline"), signature: String(fd.get("signature") ?? "").trim(), writing_preferences: s(fd, "writing_preferences") });
    return done("Profile saved");
  });
}
export async function linksAction(_: ActionState, fd: FormData) {
  return guarded(async (ctx) => {
    await core.saveLinks(db(), ctx.workspaceId, Object.fromEntries(core.PROFILE_LINKS.map((n) => [n, String(fd.get(n) ?? "")])));
    return done("Links saved");
  });
}
export async function factAction(_: ActionState, fd: FormData) {
  return guarded(async (ctx) => {
    const op = s(fd, "op");
    const id = s(fd, "factId");
    if (op === "add") await core.addFact(db(), ctx.workspaceId, { section: s(fd, "section") as core.ProfileSection, label: s(fd, "label"), value: s(fd, "value"), is_private: fd.get("is_private") === "on" });
    else if (op === "confirm") await core.confirmMemory(db(), ctx.workspaceId, [id]);
    else if (op === "confirm_all") await core.confirmMemory(db(), ctx.workspaceId, "all");
    else if (op === "delete") await db()`delete from profile_facts where id = ${id} and workspace_id = ${ctx.workspaceId}`;
    else if (op === "toggle_private") await db()`update profile_facts set is_private = not is_private where id = ${id} and workspace_id = ${ctx.workspaceId}`;
    else if (op === "edit") await db()`update profile_facts set label = ${s(fd, "label")}, value = ${String(fd.get("value") ?? "").trim()} where id = ${id} and workspace_id = ${ctx.workspaceId}`;
    return done("Saved");
  });
}

// ───────────── integrations & settings ─────────────
/** Only removes a key saved earlier: the paid OpenAI API is no longer offered, so no new key is taken. */
export async function openAIKeyAction(_: ActionState, fd: FormData) {
  return guarded(async (ctx) => {
    if (s(fd, "op") !== "remove") throw new Error("Atlas doesn't take an OpenAI API key any more. It uses your ChatGPT plan.");
    await core.removeAIConnection(db(), ctx.workspaceId, "openai_api");
    return done("OpenAI API key removed");
  });
}
export async function googleClientAction(_: ActionState, fd: FormData) {
  return guarded(async (ctx) => {
    if (s(fd, "op") === "remove") { await core.removeGoogleClient(db(), ctx.workspaceId); return done("Google OAuth client removed. Connected mailboxes will ask to reconnect."); }
    const file = fd.get("file");
    let text = s(fd, "json");
    if (file instanceof File && file.size) {
      if (file.size > 64 * 1024) throw new Error("That file is too large to be a Google OAuth client JSON.");
      text = await file.text();
    }
    if (!text) throw new Error("Choose the JSON file you downloaded from Google Cloud (or paste its contents).");
    const r = await core.importGoogleClient(db(), ctx.workspaceId, text);
    return done(`Google OAuth client saved (${r.kind === "installed" ? "Desktop app" : "Web application"}). Now click Connect Gmail.`);
  }, ["/integrations", "/settings"]);
}
export async function chatGPTAction(_: ActionState, fd: FormData) {
  return guarded(async (ctx) => {
    if (s(fd, "op") === "welcomed") { await core.markChatGPTWelcomed(db(), ctx.workspaceId); return; }
    const r = await core.signOutChatGPT(db(), ctx.workspaceId);
    return done(r.revoked ? "Signed out of ChatGPT." : "Signed out on this computer. OpenAI didn't confirm the revocation; you can also disconnect Atlas in ChatGPT settings.");
  }, ["/integrations", "/"]);
}
export async function checkCodexAction() {
  return guarded(async (ctx) => {
    await core.enqueue(db(), { workspaceId: ctx.workspaceId, type: "provider.check", priority: 1 });
    return done("Checking on your Mac. Reload in a few seconds");
  });
}
export async function emailAccountAction(_: ActionState, fd: FormData) {
  return guarded(async (ctx) => {
    const id = s(fd, "accountId");
    const op = s(fd, "op");
    if (op === "test") { const r = await core.testEmailAccount(db(), ctx.workspaceId, id); if (!r.ok) throw new Error(r.error); return done(`Verified: ${r.email}`); }
    if (op === "disconnect") { await core.disconnectEmailAccount(db(), ctx.workspaceId, id); return done("Disconnected and token revoked"); }
    if (op === "sync") { await core.enqueue(db(), { workspaceId: ctx.workspaceId, type: "mail.sync", payload: { accountId: id }, priority: 5 }); return done("Checking your mailbox now"); }
    if (op === "simulated") { await core.connectSimulatedAccount(db(), ctx.workspaceId); return done("Simulated mailbox connected (test data only)"); }
    throw new Error("Unknown operation");
  });
}
export async function workspaceSettingsAction(_: ActionState, fd: FormData) {
  return guarded(async (ctx) => {
    const settings = {
      daily_budget_usd: Number(s(fd, "daily_budget_usd")) || 0,
      monthly_budget_usd: Number(s(fd, "monthly_budget_usd")) || 0,
      retention_days: Number(s(fd, "retention_days")) || 0,
    };
    await db()`update workspaces set name = ${s(fd, "name") || "My workspace"}, settings = settings || ${db().json(settings)} where id = ${ctx.workspaceId}`;
    return done("Settings saved");
  });
}
export async function markNotificationsReadAction() {
  return guarded(async (ctx) => {
    await db()`update notifications set read_at = now() where workspace_id = ${ctx.workspaceId} and read_at is null`;
    return done("All caught up");
  });
}
export async function pauseAllAction() {
  return guarded(async (ctx) => {
    const n = await core.pauseAllOutreach(db(), ctx.workspaceId, ctx.userId);
    return done(`Everything paused: ${n} project(s) stopped, nothing will be sent or drafted until you resume.`);
  });
}
export async function resumeAllAction() {
  return guarded(async (ctx) => {
    await core.resumeAllOutreach(db(), ctx.workspaceId);
    return done("Outreach resumed. Projects stay paused until you start them.");
  });
}
export async function resolveSendAction(_: ActionState, fd: FormData) {
  return guarded(async (ctx) => {
    const r = s(fd, "resolution");
    if (r !== "confirmed_sent" && r !== "confirmed_not_sent") throw new Error("Pick sent or not sent.");
    await core.resolveUncertainSend(db(), ctx.workspaceId, ctx.userId, s(fd, "outboxId"), r);
    return done(r === "confirmed_sent" ? "Marked as sent" : "Marked as not sent. You can send it again.");
  });
}

/** Settings › Intelligence. An empty "general" goes back to "not chosen" (everything works as it did before). */
export async function intelligenceAction(_: ActionState, fd: FormData) {
  return guarded(async (ctx) => {
    const general = s(fd, "general");
    await core.setIntelligence(db(), ctx.workspaceId, ctx.userId, general ? { general, browser: s(fd, "browser") || "auto" } : null);
    return done("Saved");
  }, ["/settings", "/tasks", "/projects"]);
}
