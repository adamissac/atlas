import type { Db, Sql } from "../db/client";
import { emitEvent } from "../domain/events";
import { enqueue } from "../workflow/queue";
import { getEmailAccount, providerFor } from "./accounts";
import { storeMessage } from "./sync";
import type { EmailProvider } from "./types";

/**
 * Per-project mailbox history search (F12). Each project's "past emails" Gmail query is searched page by page
 * with a stored cursor, so a large history is covered completely and an interruption resumes where it stopped.
 * Only messages matching the project's own query are stored (privacy rule), and threads found this way are
 * linked to the project but flagged for review, since a search match is weaker evidence than a reply.
 */
export const BACKFILL_PAGE_SIZE = 100;
export const BACKFILL_PAGES_PER_JOB = 3;

/** (Re)start the history search for one project on every connected mailbox. A changed query starts over. */
export async function startProjectBackfill(sql: Db, workspaceId: string, projectId: string) {
  const [p] = await sql`select email_config->>'historical_search_query' as q from projects where id = ${projectId} and workspace_id = ${workspaceId}`;
  const query = String(p?.q ?? "").trim();
  if (!query) return 0;
  const accounts = await sql`select id from email_accounts where workspace_id = ${workspaceId} and status = 'connected'`;
  for (const a of accounts) {
    const [row] = await sql`insert into mail_backfill (account_id, project_id, query) values (${a.id}, ${projectId}, ${query})
      on conflict (account_id, project_id) do update set
        query = excluded.query,
        page_token = case when mail_backfill.query = excluded.query then mail_backfill.page_token else null end,
        status = case when mail_backfill.query = excluded.query and mail_backfill.status = 'done' then 'done' else 'pending' end,
        scanned = case when mail_backfill.query = excluded.query then mail_backfill.scanned else 0 end,
        stored = case when mail_backfill.query = excluded.query then mail_backfill.stored else 0 end,
        error = null, updated_at = now()
      returning status, page_token`;
    if (row.status !== "done") {
      await enqueue(sql, { workspaceId, projectId, type: "mail.backfill", payload: { accountId: a.id, projectId }, priority: 55, idempotencyKey: `backfill:${a.id}:${projectId}:${row.page_token ?? "start"}:${Date.now()}` });
    }
  }
  return accounts.length;
}

/** For a newly connected mailbox: start every active project's history search on it. */
export async function startAccountBackfill(sql: Db, workspaceId: string) {
  const ps = await sql`select id from projects where workspace_id = ${workspaceId} and status <> 'archived' and coalesce(email_config->>'historical_search_query','') <> ''`;
  for (const p of ps) await startProjectBackfill(sql, workspaceId, p.id);
}

/** Process up to BACKFILL_PAGES_PER_JOB pages, save the cursor after each page, re-enqueue if more remain. */
export async function runBackfill(sql: Sql, workspaceId: string, accountId: string, projectId: string, providerOverride?: EmailProvider) {
  const [row] = await sql`update mail_backfill set status = 'running', started_at = coalesce(started_at, now()), updated_at = now()
    where account_id = ${accountId} and project_id = ${projectId} and status in ('pending','error','running') returning *`;
  if (!row) return { done: true, pages: 0 };
  const account = await getEmailAccount(sql, workspaceId, accountId);
  if (account.status !== "connected") {
    await sql`update mail_backfill set status = 'error', error = 'Mailbox not connected' where account_id = ${accountId} and project_id = ${projectId}`;
    return { done: false, pages: 0 };
  }
  const provider = providerOverride ?? providerFor(sql, account);
  let token: string | undefined = row.page_token ?? undefined;
  let pages = 0;
  try {
    do {
      const page = await provider.searchPage(row.query, token, BACKFILL_PAGE_SIZE);
      let stored = 0;
      for (const id of page.ids) {
        const m = await provider.getMessage(id);
        if (m.isDraft) continue;
        const r = await storeMessage(sql, workspaceId, accountId, account.email, m, { historical: true });
        if (r.stored) stored++;
        const [t] = await sql`select id from email_threads where account_id = ${accountId} and provider_thread_id = ${m.threadId}`;
        const [linked] = await sql`select 1 from thread_project_links where thread_id = ${t.id} and project_id = ${projectId}`;
        if (!linked) {
          await sql`insert into thread_project_links (thread_id, project_id, source, confidence) values (${t.id}, ${projectId}, 'project_search', 0.6) on conflict do nothing`;
          await sql`update email_threads set needs_review = true where id = ${t.id}`;
        }
      }
      token = page.nextPageToken;
      pages++;
      // The cursor is saved after every page, so an interruption repeats at most one page (ingestion is idempotent).
      await sql`update mail_backfill set page_token = ${token ?? null}, scanned = scanned + ${page.ids.length}, stored = stored + ${stored}, updated_at = now()
        where account_id = ${accountId} and project_id = ${projectId}`;
    } while (token && pages < BACKFILL_PAGES_PER_JOB);
  } catch (e) {
    await sql`update mail_backfill set status = 'error', error = ${(e as Error).message.slice(0, 300)}, updated_at = now() where account_id = ${accountId} and project_id = ${projectId}`;
    throw e;
  }
  if (token) {
    await sql`update mail_backfill set status = 'pending' where account_id = ${accountId} and project_id = ${projectId}`;
    await enqueue(sql, { workspaceId, projectId, type: "mail.backfill", payload: { accountId, projectId }, priority: 55, idempotencyKey: `backfill:${accountId}:${projectId}:${token}` });
    return { done: false, pages };
  }
  const [fin] = await sql`update mail_backfill set status = 'done', completed_at = now(), updated_at = now() where account_id = ${accountId} and project_id = ${projectId} returning scanned, stored`;
  await emitEvent(sql, { workspaceId, projectId, type: "mail.backfill_done", message: `Past-email search finished for ${account.email}: ${fin.scanned} message(s) checked, ${fin.stored} new` });
  return { done: true, pages };
}

/** What the project page shows: how much of each mailbox's history was searched for this project. */
export async function mailCoverage(sql: Db, projectId: string) {
  return sql<{ email: string; query: string; status: string; scanned: number; stored: number; error: string | null; completed_at: Date | null }[]>`
    select a.email, b.query, b.status, b.scanned, b.stored, b.error, b.completed_at
    from mail_backfill b join email_accounts a on a.id = b.account_id where b.project_id = ${projectId} order by a.email`;
}
