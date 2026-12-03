import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { db, isSetupComplete, resolveSession, type SessionContext } from "@atlas/core";

export const SESSION_COOKIE = "atlas_session";

export const getSession = cache(async (): Promise<SessionContext | null> => {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  return resolveSession(db(), token);
});

/** Every page and action under (app) calls this; all queries are then scoped to session.workspaceId. */
export async function requireSession(): Promise<SessionContext> {
  const s = await getSession();
  if (s) return s;
  if (!(await isSetupComplete(db()))) redirect("/setup");
  redirect("/login");
}

/** Route handlers: return null instead of redirecting. */
export async function apiSession() {
  return getSession();
}
