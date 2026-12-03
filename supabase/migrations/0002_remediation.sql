-- Remediation pass (see REMEDIATION.md). Additive only: no table or user data is dropped.

-- F07: every start/resume bumps the run generation. Step jobs carry the generation they were queued for,
-- and a step from an older generation stops without writing anything.
alter table ai_runs add column if not exists generation int not null default 0;

-- F09: persistent discovery frontier (institutions, labs, search angles still to explore).
create table if not exists discovery_frontier (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  project_id uuid not null references projects(id) on delete cascade,
  kind text not null check (kind in ('institution','lab','query')),
  key text not null,
  label text not null,
  url text,
  status text not null default 'pending' check (status in ('pending','exhausted','failed')),
  visits int not null default 0,
  new_candidates int not null default 0,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (project_id, kind, key)
);
create index if not exists discovery_frontier_next on discovery_frontier (project_id, status, visits, created_at);

-- F09/F10: every candidate the agent proposes is persisted with its processing stage, so a failure resumes
-- at the failed stage instead of rediscovering (or forgetting) the person.
create table if not exists project_candidates (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  project_id uuid not null references projects(id) on delete cascade,
  frontier_id uuid references discovery_frontier(id) on delete set null,
  identity_key text not null,
  full_name text not null,
  organization text,
  payload jsonb not null,
  stage text not null default 'discovered' check (stage in ('discovered','needs_review','rejected','ready','drafted','skipped','failed')),
  attempts int not null default 0,
  last_error text,
  contact_id uuid references contacts(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (project_id, identity_key)
);
create index if not exists project_candidates_ws_identity on project_candidates (workspace_id, identity_key);
create index if not exists project_candidates_stage on project_candidates (project_id, stage);

-- F18: durable workspace-wide stop. While set, nothing is sent, no follow-up is drafted and no run steps.
alter table workspaces add column if not exists outreach_paused boolean not null default false;

-- F12: resumable, paginated per-project mailbox history search with visible coverage.
create table if not exists mail_backfill (
  account_id uuid not null references email_accounts(id) on delete cascade,
  project_id uuid not null references projects(id) on delete cascade,
  query text not null,
  page_token text,
  status text not null default 'pending' check (status in ('pending','running','done','error')),
  scanned int not null default 0,
  stored int not null default 0,
  error text,
  started_at timestamptz,
  completed_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (account_id, project_id)
);

-- F06: lifecycle of the Gmail draft Atlas saved for a draft version.
alter table outbox_jobs add column if not exists mailbox_state text
  check (mailbox_state in ('active','retired','kept_user_edited','sent_from_mailbox','missing'));

-- F04: operator resolution of an ambiguous send.
alter table outbox_jobs add column if not exists resolved_by uuid references users(id) on delete set null;
alter table outbox_jobs add column if not exists resolution text check (resolution in ('confirmed_sent','confirmed_not_sent'));

-- A re-send after an operator confirmed "not sent" needs a fresh idempotency key; keep the attempt number.
alter table outbox_jobs add column if not exists attempt_no int not null default 1;

-- F12: a thread found by a project's own history search is linked to that project, pending review.
alter table thread_project_links drop constraint if exists thread_project_links_source_check;
alter table thread_project_links add constraint thread_project_links_source_check
  check (source in ('provider_thread','message_reference','outreach_record','contact_identity','manual','ai','project_search'));
