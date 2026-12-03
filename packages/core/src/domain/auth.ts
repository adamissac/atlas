import type { Db, Sql } from "../db/client";
import { audit } from "./events";

/**
 * Accounts. Sign-in itself is Supabase Auth; Atlas keeps one `users` row per Supabase user (same id) and gives
 * every new user their own empty workspace. All data hangs off that workspace, so isolation between users is
 * the existing "every query is scoped by workspace_id" rule plus RLS on every table.
 */

export interface SessionContext {
  userId: string;
  email: string;
  displayName: string | null;
  workspaceId: string;
  workspaceName: string;
}

/** Creates (or returns) the Atlas user and their own workspace. Safe under concurrent first requests. */
export async function ensureAccount(sql: Sql, u: { id: string; email: string; name?: string | null }): Promise<SessionContext> {
  const existing = await sessionFor(sql, u.id);
  if (existing) return existing;
  return sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext(${"account:" + u.id}))`; // one workspace per user, even with parallel requests
    const again = await sessionFor(tx, u.id);
    if (again) return again;
    const email = u.email.trim().toLowerCase();
    const [clash] = await tx`select id from users where email = ${email} and id <> ${u.id}`;
    if (clash) throw new Error("An account with this email already exists. Sign in with the method you used before.");
    await tx`insert into users (id, email, display_name) values (${u.id}, ${email}, ${u.name ?? null}) on conflict (id) do nothing`;
    const [ws] = await tx`insert into workspaces (name) values (${u.name ? `${u.name}'s workspace` : "My workspace"}) returning id`;
    await tx`insert into workspace_members (workspace_id, user_id, role) values (${ws.id}, ${u.id}, 'owner')`;
    await tx`insert into user_profiles (workspace_id, full_name) values (${ws.id}, ${u.name ?? null})`;
    await audit(tx, { workspaceId: ws.id, userId: u.id, action: "workspace.created" });
    return (await sessionFor(tx, u.id))!;
  });
}

async function sessionFor(sql: Db, userId: string): Promise<SessionContext | null> {
  const [r] = await sql`
    select u.id as user_id, u.email, u.display_name, w.id as workspace_id, w.name as workspace_name
    from users u join workspace_members m on m.user_id = u.id join workspaces w on w.id = m.workspace_id
    where u.id = ${userId} order by w.created_at limit 1`;
  return r ? { userId: r.user_id, email: r.email, displayName: r.display_name, workspaceId: r.workspace_id, workspaceName: r.workspace_name } : null;
}

/** Test/dev helper: a user with a fresh workspace (no Supabase involved). */
export async function createAccount(sql: Sql, input: { email: string; name?: string; id?: string }) {
  const id = input.id ?? (await sql`select gen_random_uuid() as id`)[0].id;
  const s = await ensureAccount(sql, { id, email: input.email, name: input.name });
  return { userId: s.userId, workspaceId: s.workspaceId };
}

/**
 * Deletes everything a user owns: their workspaces (every table cascades from workspaces), then the user row.
 * Callers revoke external tokens and remove stored files first (see deleteAccountEverywhere in the web app).
 * Returns the deleted workspace ids so storage can be cleaned up.
 */
export async function deleteAccountData(sql: Sql, userId: string): Promise<string[]> {
  return sql.begin(async (tx) => {
    // Only workspaces this user owns alone; nothing else is touched.
    const owned = await tx`select m.workspace_id from workspace_members m where m.user_id = ${userId} and m.role = 'owner'
      and not exists (select 1 from workspace_members o where o.workspace_id = m.workspace_id and o.user_id <> ${userId})`;
    const ids = owned.map((r) => r.workspace_id as string);
    if (ids.length) await tx`delete from workspaces where id in ${tx(ids)}`;
    await tx`delete from users where id = ${userId}`;
    return ids;
  });
}
