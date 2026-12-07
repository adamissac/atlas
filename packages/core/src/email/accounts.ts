import type { Db } from "../db/client";
import { config } from "../config";
import { decrypt, encrypt, redact } from "../security/crypto";
import { emitEvent } from "../domain/events";
import { GmailProvider, refreshGoogleToken, revokeGoogleToken, type GoogleTokens } from "./gmail";
import { getGoogleClient } from "./google-client";
import { simulatedMailbox } from "./simulated";
import { type EmailProvider, ProviderError } from "./types";

export interface EmailAccountRow {
  id: string; workspace_id: string; provider: "gmail" | "outlook" | "mock"; email: string; display_name: string | null;
  encrypted_tokens: string | null; status: string; scopes: string[]; last_error: string | null; last_verified_at: Date | null;
}

export async function listEmailAccounts(sql: Db, workspaceId: string) {
  return sql<(Omit<EmailAccountRow, "encrypted_tokens"> & { created_at: Date; last_full_sync_at: Date | null; last_incremental_at: Date | null; sync_status: string | null; sync_error: string | null })[]>`
    select a.id, a.workspace_id, a.provider, a.email, a.display_name, a.status, a.scopes, a.last_error, a.last_verified_at, a.created_at,
      s.last_full_sync_at, s.last_incremental_at, s.status as sync_status, s.error as sync_error
    from email_accounts a left join email_sync_state s on s.account_id = a.id
    where a.workspace_id = ${workspaceId} and a.status <> 'disconnected' order by a.created_at`;
}

export async function saveGmailAccount(sql: Db, workspaceId: string, email: string, tokens: GoogleTokens) {
  const [a] = await sql`insert into email_accounts (workspace_id, provider, email, encrypted_tokens, scopes, status, last_verified_at)
    values (${workspaceId}, 'gmail', ${email}, ${encrypt(JSON.stringify(tokens))}, ${(tokens.scope ?? "").split(" ").filter(Boolean)}, 'connected', now())
    on conflict (workspace_id, provider, email) do update set
      encrypted_tokens = excluded.encrypted_tokens, scopes = excluded.scopes, status = 'connected', last_error = null, last_verified_at = now()
    returning id`;
  await sql`insert into email_sync_state (account_id) values (${a.id}) on conflict do nothing`;
  await emitEvent(sql, { workspaceId, type: "integration.connected", message: `Gmail account ${email} connected` });
  await (await import("./backfill")).startAccountBackfill(sql, workspaceId);
  return a.id as string;
}

export async function connectSimulatedAccount(sql: Db, workspaceId: string, email = "you@simulated.test") {
  if (!config.simulatedProviders) throw new Error("Simulated providers are disabled.");
  const [a] = await sql`insert into email_accounts (workspace_id, provider, email, status, last_verified_at, display_name)
    values (${workspaceId}, 'mock', ${email}, 'connected', now(), 'Simulated mailbox')
    on conflict (workspace_id, provider, email) do update set status = 'connected' returning id`;
  await sql`insert into email_sync_state (account_id) values (${a.id}) on conflict do nothing`;
  await (await import("./backfill")).startAccountBackfill(sql, workspaceId);
  return a.id as string;
}

export async function getEmailAccount(sql: Db, workspaceId: string, accountId: string) {
  const [a] = await sql<EmailAccountRow[]>`select * from email_accounts where id = ${accountId} and workspace_id = ${workspaceId}`;
  if (!a) throw new Error("Email account not found");
  return a;
}

export async function markAccountError(sql: Db, account: EmailAccountRow, err: unknown) {
  const auth = err instanceof ProviderError && err.kind === "auth";
  await sql`update email_accounts set status = ${auth ? "reauth_required" : "error"}, last_error = ${redact(String((err as Error).message))} where id = ${account.id}`;
  await emitEvent(sql, {
    workspaceId: account.workspace_id, type: "provider.disconnected", severity: "error",
    message: auth ? `Gmail ${account.email} needs to be reconnected` : `Gmail ${account.email} error: ${redact((err as Error).message).slice(0, 200)}`,
  });
}

/** Build a provider client for an account. Tokens are decrypted here, inside the server/worker only. */
export function providerFor(sql: Db, account: EmailAccountRow): EmailProvider {
  if (account.provider === "mock") return simulatedMailbox(account.email);
  if (account.provider === "gmail") {
    let tokens: GoogleTokens = JSON.parse(decrypt(account.encrypted_tokens!));
    return new GmailProvider(async () => {
      if (tokens.expires_at - Date.now() < 60_000) {
        try {
          const client = await getGoogleClient(sql, account.workspace_id);
          if (!client) throw new ProviderError("Google OAuth client was removed. Import it again in Integrations, then reconnect.", "auth");
          tokens = await refreshGoogleToken(client, tokens);
        } catch (e) {
          await markAccountError(sql, account, e);
          throw e;
        }
        await sql`update email_accounts set encrypted_tokens = ${encrypt(JSON.stringify(tokens))} where id = ${account.id}`;
      }
      return tokens.access_token;
    });
  }
  throw new Error(`Email provider ${account.provider} is not connected in this build`);
}

/** Real verification: call the provider and confirm the mailbox identity. */
export async function testEmailAccount(sql: Db, workspaceId: string, accountId: string) {
  const a = await getEmailAccount(sql, workspaceId, accountId);
  try {
    const p = await providerFor(sql, a).getProfile();
    if (p.email.toLowerCase() !== a.email.toLowerCase()) throw new Error(`Token belongs to ${p.email}, expected ${a.email}`);
    await sql`update email_accounts set status = 'connected', last_error = null, last_verified_at = now() where id = ${a.id}`;
    return { ok: true as const, email: p.email };
  } catch (e) {
    await markAccountError(sql, a, e);
    return { ok: false as const, error: redact((e as Error).message) };
  }
}

export async function disconnectEmailAccount(sql: Db, workspaceId: string, accountId: string) {
  const a = await getEmailAccount(sql, workspaceId, accountId);
  if (a.provider === "gmail" && a.encrypted_tokens) {
    const t: GoogleTokens = JSON.parse(decrypt(a.encrypted_tokens));
    await revokeGoogleToken(t.refresh_token ?? t.access_token);
  }
  await sql`update email_accounts set status = 'disconnected', encrypted_tokens = null where id = ${a.id}`;
  const cancelled = await sql`update outbox_jobs set status = 'cancelled', last_error = 'Account disconnected' where email_account_id = ${a.id} and status = 'pending' returning draft_id, action`;
  const sends = cancelled.filter((c) => c.action === "send").map((c) => c.draft_id);
  if (sends.length) await sql`update email_drafts set status = 'approved', updated_at = now() where id in ${sql(sends)} and status in ('queued','sending')`;
  await emitEvent(sql, { workspaceId, type: "integration.disconnected", message: `${a.provider} account ${a.email} disconnected` });
}

export type MailCheck = { at: string; ms: number; full: boolean; looked: number; stored: number; error?: string };

/**
 * Is mail really being read and sent? Per mailbox: when it was last checked, what the last checks did, whether a check is
 * running or queued now; plus emails on their way out and ones that failed. Read-only; shown as Inbox's "Mail" line.
 */
export async function mailStatus(sql: Db, workspaceId: string) {
  const accounts = await sql<{ id: string; email: string; provider: string; status: string; last_error: string | null; checked: Date | null; sync_status: string | null; sync_error: string | null; checks: MailCheck[]; queued: boolean }[]>`
    select a.id, a.email, a.provider, a.status, a.last_error, s.last_incremental_at as checked, s.status as sync_status, s.error as sync_error,
      coalesce(s.recent_checks, '[]'::jsonb) as checks,
      exists (select 1 from workflow_jobs j where j.workspace_id = ${workspaceId} and j.type = 'mail.sync' and j.payload->>'accountId' = a.id::text and j.status in ('queued', 'running') and j.run_at <= now()) as queued
    from email_accounts a left join email_sync_state s on s.account_id = a.id
    where a.workspace_id = ${workspaceId} and a.status <> 'disconnected' order by a.created_at`;
  const [out] = await sql<{ sending: number; failed: number; uncertain: number; sent_today: number }[]>`
    select count(*) filter (where status in ('pending', 'in_progress'))::int as sending,
      count(*) filter (where status = 'failed' and updated_at > now() - interval '7 days')::int as failed,
      count(*) filter (where status = 'uncertain')::int as uncertain,
      (select count(*)::int from sent_messages m where m.workspace_id = ${workspaceId} and m.sent_at > now() - interval '24 hours') as sent_today
    from outbox_jobs where workspace_id = ${workspaceId}`;
  return { accounts, outbox: out };
}
