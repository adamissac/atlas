import "server-only";
import { redirect } from "next/navigation";
import { cache } from "react";
import { db, ensureAccount, type SessionContext } from "@atlas/core";
import { supabaseServer } from "@/lib/supabase/server";

/**
 * The signed-in user's Atlas account. Identity comes only from the verified Supabase token (getClaims checks
 * its signature); the workspace comes from the database. Nothing from the request body or URL decides it.
 */
export const getSession = cache(async (): Promise<SessionContext | null> => {
  const supabase = await supabaseServer();
  const { data } = await supabase.auth.getClaims();
  const c = data?.claims;
  if (!c?.sub || !c.email) return null;
  const meta = (c.user_metadata ?? {}) as { full_name?: string; name?: string };
  return ensureAccount(db(), { id: c.sub, email: String(c.email), name: meta.full_name ?? meta.name ?? null });
});

/** Every page and action under (app) calls this; all queries are then scoped to session.workspaceId. */
export async function requireSession(): Promise<SessionContext> {
  const s = await getSession();
  if (s) return s;
  redirect("/login");
}

/** Route handlers: return null instead of redirecting. */
export async function apiSession() {
  return getSession();
}
