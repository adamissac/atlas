"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import * as core from "@atlas/core";
import { db } from "@atlas/core";
import type { ActionState } from "@/app/actions";
import { requireSession } from "@/lib/session";

const done = (ok: string): ActionState => ({ ok, at: Date.now() });
const fail = (error: string): ActionState => ({ error, at: Date.now() });
const s = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();

/** A task from one sentence and one link (or several links: one task each, grouped). Atlas prepares only; anything sent to a site waits for the owner's OK. */
export async function createTaskAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await requireSession();
  const goal = s(fd, "goal"), links = s(fd, "link").split(/\s+/).filter(Boolean);
  if (goal.length < 5) return fail("Say what you'd like done.");
  if (!links.length) return fail("Add the link to the page Atlas should start from.");
  if (links.length > 20) return fail("That is more than 20 links. Start them in smaller groups.");
  const urls: URL[] = [];
  for (const link of links) { try { urls.push(new URL(/^https?:\/\//i.test(link) ? link : `https://${link}`)); } catch { return fail(`"${link.slice(0, 80)}" is not a link.`); } }
  const sql = db();
  // Files the owner ticked, by their current version in Library. Only those can ever be attached, and each attaching waits for an OK.
  const picked = new Set(fd.getAll("file").map(String));
  const uploads = (await core.listDocuments(sql, ctx.workspaceId)).filter((d) => picked.has(d.version_id)).slice(0, 10)
    .map((d, i) => ({ handle: `file${i + 1}`, name: String(d.filename), documentVersionId: String(d.version_id), sha256: String(d.sha256) }));
  // Only what the owner confirmed and did not mark private, picked for this request (the same memory Outreach uses).
  const memory = await core.retrieveMemory(sql, ctx.workspaceId, { focus: goal, facts: 40, examples: 0 });
  const facts = memory.facts.filter((f) => f.kind === "fact" && f.value.length <= 300).map((f) => ({ key: f.id, label: f.label || f.section, value: f.value, source: "Library" }));
  let id: string;
  try {
    // The model picked on the form, else the browser model from Settings › Intelligence. Neither set: as before (the task's own default).
    const pick = s(fd, "model") || (await core.getIntelligence(sql, ctx.workspaceId))?.browser;
    const model = pick === "codex_local" ? { model: { provider: "codex_local" } } : pick ? { model: { provider: "atlas", model: core.atlasPick(pick).id } } : {};
    const specs = urls.map((url) => ({ goal, startUrl: url.toString(), allowedDomains: [url.hostname], allowLoopback: /^(localhost|127\.0\.0\.1)$/.test(url.hostname) && !core.config.isHosted, facts, uploads, ...model }));
    id = specs.length === 1 ? await core.createTask(sql, { workspaceId: ctx.workspaceId, userId: ctx.userId, spec: specs[0] }) : await core.createTaskBatch(sql, { workspaceId: ctx.workspaceId, userId: ctx.userId, specs });
  } catch (e) { return fail((e as Error).message); }
  revalidatePath("/tasks", "layout");
  redirect(`/tasks/${id}`);
}

export async function taskControlAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await requireSession();
  const op = s(fd, "op") as "run" | "pause" | "cancel";
  if (!["run", "pause", "cancel"].includes(op)) return fail("Unknown action.");
  const ok = await core.controlTask(db(), ctx.workspaceId, s(fd, "taskId"), op, ctx.userId);
  revalidatePath("/tasks", "layout");
  return ok ? done(op === "cancel" ? "Cancelled" : op === "pause" ? "Pausing" : "Resumed") : fail("This task is already over.");
}

export async function taskAnswerAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await requireSession();
  const answer = s(fd, "answer");
  if (!answer) return fail("Type an answer.");
  const ok = await core.answerTask(db(), ctx.workspaceId, s(fd, "taskId"), answer, ctx.userId);
  revalidatePath("/tasks", "layout");
  return ok ? done("Sent to Atlas") : fail("This task is no longer waiting for an answer.");
}

export async function taskApprovalAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await requireSession();
  const approve = s(fd, "decision") === "approve";
  const ok = await core.decideApproval(db(), ctx.workspaceId, s(fd, "approvalId"), approve, ctx.userId);
  revalidatePath("/tasks", "layout");
  return ok ? done(approve ? "OK given for exactly this" : "Declined. Nothing was sent.") : fail("This request has expired or was already answered.");
}

/** Change one answer instead of giving the OK: the request is refused, Atlas enters the new value and asks again. */
export async function taskCorrectAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await requireSession();
  const field = s(fd, "field"), value = s(fd, "value");
  if (!field) return fail("Choose which answer to change.");
  const ok = await core.correctApproval(db(), ctx.workspaceId, s(fd, "approvalId"), field, value, ctx.userId);
  revalidatePath("/tasks", "layout");
  return ok ? done("Changed. Nothing was sent; Atlas will ask again with the new answer.") : fail("This request has expired or was already answered.");
}

export async function taskDeleteAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await requireSession();
  try { await core.deleteTask(db(), ctx.workspaceId, s(fd, "taskId"), ctx.userId); } catch (e) { return fail((e as Error).message); }
  revalidatePath("/tasks", "layout");
  return done("Deleted");
}
