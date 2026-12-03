import type { Db } from "../db/client";
import { hashPassword, randomToken, sha256, verifyPassword } from "../security/crypto";
import { audit } from "./events";

export const SESSION_TTL_DAYS = 30;

export async function isSetupComplete(sql: Db) {
  const [r] = await sql`select count(*)::int as n from users`;
  return r.n > 0;
}

/** First-run: create the owner account and its workspace. Refuses if any user exists. */
export async function createOwner(sql: Db, input: { email: string; password: string; name?: string; workspaceName?: string }) {
  if (input.password.length < 10) throw new Error("Password must be at least 10 characters.");
  return (sql as import("../db/client").Sql).begin(async (tx) => {
    const [{ n }] = await tx`select count(*)::int as n from users`;
    if (n > 0) throw new Error("Setup has already been completed.");
    const [user] = await tx`insert into users (email, display_name, password_hash)
      values (${input.email.trim().toLowerCase()}, ${input.name ?? null}, ${await hashPassword(input.password)}) returning id`;
    const [ws] = await tx`insert into workspaces (name) values (${input.workspaceName || "My workspace"}) returning id`;
    await tx`insert into workspace_members (workspace_id, user_id, role) values (${ws.id}, ${user.id}, 'owner')`;
    await tx`insert into user_profiles (workspace_id, full_name) values (${ws.id}, ${input.name ?? null})`;
    await audit(tx, { workspaceId: ws.id, userId: user.id, action: "workspace.created" });
    return { userId: user.id as string, workspaceId: ws.id as string };
  });
}

/** Failed sign-ins allowed per 15 minutes, counted in the database so it holds across server instances (Vercel). */
export const LOGIN_FAILURE_LIMIT = 10;

export class TooManyAttemptsError extends Error {}

export async function login(sql: Db, email: string, password: string) {
  const [{ n }] = await sql`select count(*)::int as n from audit_logs where action = 'login.failed' and created_at > now() - interval '15 minutes'`;
  if (n >= LOGIN_FAILURE_LIMIT) throw new TooManyAttemptsError("Too many sign-in attempts. Try again in 15 minutes.");
  const [u] = await sql`select id, password_hash from users where email = ${email.trim().toLowerCase()}`;
  // Always run a hash comparison to keep timing uniform.
  const ok = await verifyPassword(password, u?.password_hash ?? "scrypt$AAAA$AAAA");
  if (!u || !ok) {
    await sql`insert into audit_logs (action, metadata) values ('login.failed', ${sql.json({ email: email.trim().toLowerCase().slice(0, 200) })})`;
    return null;
  }
  const token = randomToken();
  await sql`insert into sessions (user_id, token_hash, expires_at)
            values (${u.id}, ${sha256(token)}, now() + ${SESSION_TTL_DAYS + " days"}::interval)`;
  return token;
}

export interface SessionContext {
  userId: string;
  email: string;
  displayName: string | null;
  workspaceId: string;
  workspaceName: string;
}

export async function resolveSession(sql: Db, token: string | undefined): Promise<SessionContext | null> {
  if (!token) return null;
  const [r] = await sql`
    select u.id as user_id, u.email, u.display_name, w.id as workspace_id, w.name as workspace_name
    from sessions s join users u on u.id = s.user_id
    join workspace_members m on m.user_id = u.id
    join workspaces w on w.id = m.workspace_id
    where s.token_hash = ${sha256(token)} and s.expires_at > now()
    order by w.created_at limit 1`;
  if (!r) return null;
  return { userId: r.user_id, email: r.email, displayName: r.display_name, workspaceId: r.workspace_id, workspaceName: r.workspace_name };
}

export async function logout(sql: Db, token: string) {
  await sql`delete from sessions where token_hash = ${sha256(token)}`;
}
