"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import * as core from "@atlas/core";
import { requireSession } from "@/lib/session";
import { supabaseAdmin, supabaseServer } from "@/lib/supabase/server";

type State = { ok?: string; error?: string; at?: number } | null;
const s = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();
const err = (error: string): State => ({ error, at: Date.now() });
/** Only same-site relative paths, so a crafted ?next= can't send people elsewhere after sign-in. */
const safeNext = (v: string) => (/^\/(?!\/)[\w\-/?=&.%]*$/.test(v) ? v : "/");
const callback = (next = "/") => `${core.config.appUrl}/auth/confirm?next=${encodeURIComponent(next)}`;
/** Supabase's messages are fine to show, except ones that would reveal whether an email has an account. */
const friendly = (m: string) => (/invalid login credentials/i.test(m) ? "Incorrect email or password." : m);

export async function signInAction(_: State, fd: FormData): Promise<State> {
  const supabase = await supabaseServer();
  const { error } = await supabase.auth.signInWithPassword({ email: s(fd, "email"), password: String(fd.get("password") ?? "") });
  if (error) return err(friendly(error.message));
  redirect(safeNext(s(fd, "next")));
}

export async function signUpAction(_: State, fd: FormData): Promise<State> {
  const parsed = z.object({
    email: z.string().email("Enter a valid email."),
    password: z.string().min(10, "Use at least 10 characters."),
    name: z.string().max(100).optional(),
  }).safeParse({ email: s(fd, "email"), password: String(fd.get("password") ?? ""), name: s(fd, "name") || undefined });
  if (!parsed.success) return err(parsed.error.issues[0].message);
  const supabase = await supabaseServer();
  const { data, error } = await supabase.auth.signUp({
    email: parsed.data.email, password: parsed.data.password,
    options: { emailRedirectTo: callback("/"), data: { full_name: parsed.data.name } },
  });
  if (error) return err(error.message);
  if (data.session) redirect("/"); // email confirmation turned off
  return { ok: "Check your email to confirm your account, then sign in.", at: Date.now() };
}

export async function magicLinkAction(_: State, fd: FormData): Promise<State> {
  const email = z.string().email().safeParse(s(fd, "email"));
  if (!email.success) return err("Enter a valid email.");
  const supabase = await supabaseServer();
  const { error } = await supabase.auth.signInWithOtp({ email: email.data, options: { emailRedirectTo: callback(safeNext(s(fd, "next"))), shouldCreateUser: true } });
  if (error) return err(error.message);
  return { ok: "Check your email for a sign-in link.", at: Date.now() };
}

export async function googleSignInAction(fd: FormData) {
  const supabase = await supabaseServer();
  const { data, error } = await supabase.auth.signInWithOAuth({ provider: "google", options: { redirectTo: callback(safeNext(s(fd, "next"))) } });
  if (error || !data.url) redirect(`/login?error=${encodeURIComponent(error?.message ?? "Google sign-in is not available.")}`);
  redirect(data.url);
}

export async function forgotPasswordAction(_: State, fd: FormData): Promise<State> {
  const email = z.string().email().safeParse(s(fd, "email"));
  if (!email.success) return err("Enter a valid email.");
  const supabase = await supabaseServer();
  await supabase.auth.resetPasswordForEmail(email.data, { redirectTo: callback("/reset-password") });
  // Same answer whether or not the address has an account.
  return { ok: "If that email has an account, a reset link is on its way.", at: Date.now() };
}

export async function updatePasswordAction(_: State, fd: FormData): Promise<State> {
  await requireSession();
  const password = String(fd.get("password") ?? "");
  if (password.length < 10) return err("Use at least 10 characters.");
  if (password !== String(fd.get("confirm") ?? "")) return err("Passwords do not match.");
  const supabase = await supabaseServer();
  const { error } = await supabase.auth.updateUser({ password });
  if (error) return err(error.message);
  redirect("/");
}

export async function logoutAction() {
  const supabase = await supabaseServer();
  await supabase.auth.signOut();
  redirect("/login");
}

/** Signs out every device (revokes all refresh tokens for this user). */
export async function logoutEverywhereAction() {
  const supabase = await supabaseServer();
  await supabase.auth.signOut({ scope: "global" });
  redirect("/login");
}

export async function deleteAccountAction(_: State, fd: FormData): Promise<State> {
  const ctx = await requireSession();
  if (s(fd, "confirm").toLowerCase() !== ctx.email.toLowerCase()) return err(`Type ${ctx.email} to confirm.`);
  try {
    await core.audit(core.db(), { workspaceId: ctx.workspaceId, userId: ctx.userId, action: "account.delete_requested" });
    await core.deleteAccountEverywhere(core.db(), ctx.userId);
    const { error } = await supabaseAdmin().auth.admin.deleteUser(ctx.userId);
    if (error) return err(`Your data was deleted, but the sign-in could not be removed: ${error.message}`);
  } catch (e) {
    return err((e as Error).message);
  }
  const supabase = await supabaseServer();
  await supabase.auth.signOut().catch(() => {});
  redirect("/login?deleted=1");
}
