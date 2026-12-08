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

/** A task from one sentence and one link. Atlas prepares only; anything sent to the site waits for the owner's OK. */
export async function createTaskAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await requireSession();
  const goal = s(fd, "goal"), link = s(fd, "link");
  if (goal.length < 5) return fail("Say what you'd like done.");
  let url: URL;
  try { url = new URL(/^https?:\/\//i.test(link) ? link : `https://${link}`); } catch { return fail("Add the link to the page Atlas should start from."); }
  const sql = db();
  const loopback = /^(localhost|127\.0\.0\.1)$/.test(url.hostname);
  // Only what the owner confirmed and did not mark private, picked for this request (the same memory Outreach uses).
  const memory = await core.retrieveMemory(sql, ctx.workspaceId, { focus: goal, facts: 40, examples: 0 });
  const facts = memory.facts.filter((f) => f.kind === "fact" && f.value.length <= 300).map((f) => ({ key: f.id, label: f.label || f.section, value: f.value, source: "Library" }));
  let id: string;
  try {
    // The model picked on the form, else the browser model from Settings › Intelligence. Neither set: as before (the task's own default).
    const pick = s(fd, "model") || (await core.getIntelligence(sql, ctx.workspaceId))?.browser;
    const model = pick ? { model: { provider: "atlas", model: core.atlasPick(pick).id } } : {};
    id = await core.createTask(sql, { workspaceId: ctx.workspaceId, userId: ctx.userId, spec: { goal, startUrl: url.toString(), allowedDomains: [url.hostname], allowLoopback: loopback && !core.config.isHosted, facts, ...model } });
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
