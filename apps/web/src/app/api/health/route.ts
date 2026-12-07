import * as core from "@atlas/core";

export const dynamic = "force-dynamic";

/**
 * Check without signing in: up/down, whether the database fits this code, and whether the Mac worker runs the same version.
 * With ?deep=1 it also loads what Home, Projects, Inbox, Library, Settings and Ask Atlas load, on the real data, inside a
 * transaction that is always rolled back, and reports the mail state. It returns only ok/failed per place and counts:
 * no data, no names, no addresses. The site is behind Vercel's own sign-in, so strangers can't reach it.
 */
export async function GET(req: Request) {
  const code = (process.env.VERCEL_GIT_COMMIT_SHA ?? "").slice(0, 7) || "local";
  const sql = core.db();
  try {
    await sql`select 1`;
    const s = await core.schemaStatus(sql);
    const w = await core.workerStatus(sql);
    const mac = w.workers.find((r) => r.online && r.mode !== "cloud");
    const body: Record<string, unknown> = {
      ok: s.ok, code, database: "up", schema: s.ok ? "current" : "behind", schema_needed: s.head, schema_applied: s.dbHead, missing: s.missing.length,
      worker: w.online ? "online" : "offline", mac_worker: mac ? (core.workerMatches(mac.version) ? "current" : "outdated") : "offline",
      // What the Mac runs (schema and commit) and since when, so "outdated" can be told apart: never restarted, or restarted on old code.
      ...(mac ? { mac_version: mac.version, mac_started_min_ago: Math.round((Date.now() - new Date(mac.started_at).getTime()) / 60000) } : {}),
      mac_update_tried_min_ago: await sql`select round(extract(epoch from now() - max(created_at)) / 60)::int as m from agent_events where type = 'worker.update_started'`.then((r) => r[0]?.m ?? null),
    };
    if (s.ok && new URL(req.url).searchParams.get("deep") === "1") body.places = await deepCheck(sql);
    return Response.json(body, { status: s.ok ? 200 : 503 });
  } catch {
    return Response.json({ ok: false, code, database: "down" }, { status: 503 });
  }
}

const ROLLBACK = new Error("rollback");

async function deepCheck(sql: core.Sql) {
  const out: Record<string, unknown> = {};
  await sql.begin(async (tx) => {
    const [ws] = await tx<{ id: string }[]>`select id from workspaces order by created_at limit 1`;
    if (!ws) { out.workspace = "none yet"; throw ROLLBACK; }
    const id = ws.id;
    const ms: Record<string, number> = {};
    out.ms = ms;
    const p0 = Date.now(); await tx`select 1`; ms.db_round_trip = Date.now() - p0;
    const step = async (name: string, f: () => Promise<unknown>) => {
      await tx`savepoint s`;
      const t0 = Date.now();
      try { await f(); out[name] = "ok"; ms[name] = Date.now() - t0; await tx`release savepoint s`; }
      catch (e) { out[name] = `failed: ${core.redact((e as Error).message).slice(0, 160)}`; await tx`rollback to savepoint s`; }
    };
    await step("home", () => Promise.all([core.overviewStats(tx, id), core.homeDigest(tx, id, new Date()), core.dueReminders(tx, id), core.repliesWaiting(tx, id), core.replyInsight(tx, id), core.listProjects(tx, id), core.listEmailAccounts(tx, id), core.listAIConnections(tx, id)]));
    await step("projects", async () => {
      const ps = await core.listProjects(tx, id);
      for (const p of ps.slice(0, 5)) await core.trackerRows(tx, id, p.id);
    });
    await step("inbox", () => tx`select t.id from email_threads t where t.workspace_id = ${id} order by t.last_message_at desc nulls last limit 50`);
    await step("library", () => Promise.all([core.listContacts(tx, id), core.listDocuments(tx, id), core.getProfile(tx, id)]));
    await step("settings", () => Promise.all([core.listAIConnections(tx, id), core.listEmailAccounts(tx, id), core.workerStatus(tx)]));
    await step("ask_atlas", () => tx`select id from agent_messages where workspace_id = ${id} and archived_at is null order by created_at desc limit 50`);
    // Mail: is a mailbox connected, when did it last sync, is anything stuck?
    const accounts = await tx<{ status: string; last_error: string | null; synced: Date | null; sync_error: string | null; checks: core.MailCheck[] }[]>`
      select a.status, a.last_error, greatest(s.last_incremental_at, s.last_full_sync_at) as synced, s.error as sync_error, coalesce(s.recent_checks, '[]'::jsonb) as checks
      from email_accounts a left join email_sync_state s on s.account_id = a.id where a.workspace_id = ${id}`;
    const [ob] = await tx<{ queued: number; failed: number; uncertain: number; sent_24h: number }[]>`
      select count(*) filter (where status in ('pending', 'in_progress'))::int as queued, count(*) filter (where status = 'failed')::int as failed,
        count(*) filter (where status = 'uncertain')::int as uncertain,
        (select count(*)::int from sent_messages m where m.workspace_id = ${id} and m.sent_at > now() - interval '24 hours') as sent_24h
      from outbox_jobs where workspace_id = ${id}`;
    out.mail = {
      mailboxes: accounts.length,
      connected: accounts.filter((a) => a.status === "connected").length,
      needs_sign_in: accounts.filter((a) => a.status === "reauth_required").length,
      minutes_since_sync: accounts.length ? Math.round((Date.now() - Math.max(0, ...accounts.map((a) => a.synced?.getTime() ?? 0))) / 60000) : null,
      sync_errors: accounts.filter((a) => a.sync_error || a.last_error).length,
      outbox: ob,
      // The last few checks, numbers only: proof that mail is really being read (looked at / kept about projects / failed).
      last_checks: accounts.flatMap((a) => a.checks).sort((x, y) => y.at.localeCompare(x.at)).slice(0, 5)
        .map((c) => ({ minutes_ago: Math.round((Date.now() - Date.parse(c.at)) / 60000), full: c.full, looked: c.looked, kept: c.stored, failed: !!c.error })),
    };
    // The job queue: what is waiting, for how long, and what failed lately (type and a short reason only).
    out.jobs = {
      waiting: await tx`select type, count(*)::int as n, round(extract(epoch from now() - min(run_at)) / 60)::int as oldest_minutes
        from workflow_jobs where workspace_id = ${id} and status = 'queued' and run_at <= now() group by type order by n desc`,
      running: await tx`select type, round(extract(epoch from now() - updated_at) / 60)::int as minutes, attempts, split_part(locked_by, '-', 1) as worker
        from workflow_jobs where workspace_id = ${id} and status = 'running' order by 2 desc limit 10`,
      failed_24h: (await tx<{ type: string; error: string | null; at: Date }[]>`select type, last_error as error, updated_at as at from workflow_jobs
        where workspace_id = ${id} and (status = 'failed' or (status = 'queued' and attempts > 0 and last_error is not null)) and updated_at > now() - interval '24 hours' order by updated_at desc limit 8`)
        .map((j) => ({ type: j.type, minutes_ago: Math.round((Date.now() - j.at.getTime()) / 60000), error: core.redact(String(j.error ?? "")).replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, "(address)").slice(0, 140) })),
      done_1h: await tx`select type, count(*)::int as n, round(avg(extract(epoch from updated_at - created_at)))::int as avg_seconds_asked_to_done
        from workflow_jobs where workspace_id = ${id} and status = 'succeeded' and updated_at > now() - interval '3 hours' group by type`,
    };
    // What the AI was stopped from doing lately (the kind of tool only; the message is written by Atlas, not the model).
    out.ai_blocked_24h = (await tx<{ message: string; at: Date }[]>`select message, created_at as at from agent_events
      where workspace_id = ${id} and type = 'security.blocked' and created_at > now() - interval '24 hours' order by created_at desc limit 5`)
      .map((e) => ({ minutes_ago: Math.round((Date.now() - e.at.getTime()) / 60000), what: e.message.replace(/^Stopped the agent: it tried to use an? /, "").replace(/, which.*$/, "").slice(0, 120) }));
    // The latest research run: did the AI actually search the web, and what did it say it found?
    const [run] = await tx<{ id: string; status: string; step: number | null; summary: string | null; created_at: Date }[]>`
      select id, status, (checkpoint->>'step')::int as step, left(checkpoint->>'last_summary', 400) as summary, created_at
      from ai_runs where workspace_id = ${id} order by created_at desc limit 1`;
    if (run) {
      const [ev] = await tx<{ searches: number; steps: number; results: number; rejected: number; model_errors: number }[]>`
        select count(*) filter (where type = 'tool.web_search')::int as searches, count(*) filter (where type = 'research.started')::int as steps,
          count(*) filter (where type = 'research.result' and message ~ '^(Verified|Found)')::int as results,
          count(*) filter (where type = 'research.candidate_rejected')::int as rejected, count(*) filter (where type = 'agent.error')::int as model_errors
        from agent_events where workspace_id = ${id} and run_id = ${run.id}`;
      const [ai] = await tx<{ n: number; avg_s: number | null; tools: number; model: string | null; provider: string | null; out_tokens: number | null }[]>`
        select count(*)::int as n, round(avg(duration_ms) / 1000)::int as avg_s, coalesce(sum(tool_calls), 0)::int as tools, max(model) as model,
          max(provider) as provider, round(avg(output_tokens))::int as out_tokens from usage_records where run_id = ${run.id}`;
      out.last_run = { status: run.status, minutes_ago: Math.round((Date.now() - run.created_at.getTime()) / 60000), step: run.step, ...ev, ai_turns: ai, model_summary: run.summary };
    }
    throw ROLLBACK;
  }).catch((e) => { if (e !== ROLLBACK) throw e; });
  return out;
}
