-- Atlas 2.0: Atlas's own models as an AI option, and Tasks (work Atlas does in its own browser).
-- Additive only: one more allowed provider name and four new tables. Nothing existing is changed or removed, and code
-- from before this migration works against it unchanged.

-- 'atlas' = Atlas's built-in models (open weights served by Atlas's own inference service). No account to connect.
alter table ai_connections drop constraint if exists ai_connections_provider_check;
alter table ai_connections add constraint ai_connections_provider_check check (provider in ('codex_local','openai_api','simulated','chatgpt','atlas'));

-- One task = one outcome the owner asked for. A batch is a parent with children; a parent's progress is read from its
-- children, never stored as a percentage. `spec` is the versioned TaskSpec (tasks/schemas.ts): goal, sites in scope,
-- confirmed facts, allowed kinds of action, budgets. `provider`/`model` are what actually ran, written by the runner.
create table if not exists tasks (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  user_id uuid references users(id) on delete set null,
  parent_id uuid references tasks(id) on delete cascade,
  goal text not null check (length(goal) between 1 and 4000),
  spec jsonb not null,
  status text not null default 'queued' check (status in ('queued','planning','running','waiting_for_input','waiting_for_login',
    'waiting_for_approval','paused','verifying','prepared','completed','partial','blocked','failed','uncertain','cancelled')),
  status_reason text,
  -- What the owner asked the runner to do next. The runner reads it before every action (the kill switch).
  control text not null default 'run' check (control in ('run','pause','cancel','takeover')),
  -- The owner's answer to the question a waiting task asked. The runner takes it and clears it.
  owner_input jsonb,
  provider text,
  model text,
  result jsonb,
  steps_used int not null default 0,
  -- One runner at a time. `lease_token` only ever grows; a runner whose token is no longer current must stop.
  lease_owner text,
  lease_token bigint not null default 0,
  lease_until timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  finished_at timestamptz
);
create index if not exists tasks_workspace_recent on tasks (workspace_id, created_at desc);
create index if not exists tasks_claimable on tasks (status, created_at) where status = 'queued';
create index if not exists tasks_parent on tasks (parent_id) where parent_id is not null;

-- One row per loop turn: what Atlas saw (revision, page), what the model proposed, what the policy decided, and what
-- actually happened. A short public summary only; no model scratchpad is stored.
create table if not exists task_steps (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  task_id uuid not null references tasks(id) on delete cascade,
  seq int not null,
  observation_rev int not null,
  page_url text,
  proposal jsonb,
  risk text,
  decision text not null check (decision in ('allow','needs_approval','deny','pause','invalid')),
  decision_reason text,
  receipt jsonb,
  screenshot_key text,
  model text,
  input_tokens int,
  output_tokens int,
  duration_ms int,
  idempotency_key text not null,
  created_at timestamptz not null default now(),
  unique (task_id, seq),
  unique (task_id, idempotency_key)
);

-- The owner's OK for one exact action. `action_hash` covers the task, the action, the page and what is on the form, so
-- an approval cannot be used for anything else, and it expires.
create table if not exists task_approvals (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  task_id uuid not null references tasks(id) on delete cascade,
  step_seq int not null,
  action_hash text not null,
  summary jsonb not null,
  status text not null default 'pending' check (status in ('pending','approved','rejected','expired','used','invalidated')),
  decided_by uuid references users(id) on delete set null,
  decided_at timestamptz,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists task_approvals_task on task_approvals (task_id, status);

-- Files a task made or fetched (screenshots, downloads). Bytes live in private storage under `storage_key`.
create table if not exists task_artifacts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  task_id uuid not null references tasks(id) on delete cascade,
  kind text not null check (kind in ('screenshot','download','report')),
  name text not null,
  mime text not null,
  size_bytes bigint not null,
  sha256 text not null,
  storage_key text not null,
  created_at timestamptz not null default now()
);
create index if not exists task_artifacts_task on task_artifacts (task_id, created_at);

alter table tasks enable row level security;
alter table task_steps enable row level security;
alter table task_approvals enable row level security;
alter table task_artifacts enable row level security;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on table public.tasks, public.task_steps, public.task_approvals, public.task_artifacts from anon, authenticated';
  end if;
end $$;
