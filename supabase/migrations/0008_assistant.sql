-- Assistant-first Atlas: the user's original request and what Atlas understood, a memory built on profile facts,
-- conversations that are not tied to a project, and the actions the assistant took or proposed. Additive only.

alter table projects add column if not exists brief text;
alter table projects add column if not exists understanding jsonb not null default '{}'::jsonb;

-- Memory: a profile fact is one kind of thing Atlas remembers. Preferences, instructions, exclusions and approved
-- writing examples live in the same table so there is one place to inspect, correct and delete them.
alter table profile_facts add column if not exists kind text not null default 'fact';
alter table profile_facts drop constraint if exists profile_facts_kind_check;
alter table profile_facts add constraint profile_facts_kind_check check (kind in ('fact', 'preference', 'instruction', 'exclusion', 'example'));
alter table profile_facts add column if not exists project_id uuid references projects(id) on delete cascade; -- null = everywhere
alter table profile_facts add column if not exists enabled boolean not null default true;
alter table profile_facts add column if not exists updated_at timestamptz not null default now();
alter table profile_facts add column if not exists tsv tsvector generated always as (to_tsvector('english', label || ' ' || value)) stored;
create index if not exists profile_facts_tsv on profile_facts using gin (tsv);
create index if not exists profile_facts_scope on profile_facts (workspace_id, kind, project_id);

-- Ask Atlas works before any project exists, and remembers what the user was looking at.
alter table agent_messages alter column project_id drop not null;
alter table agent_messages add column if not exists context jsonb not null default '{}'::jsonb;
alter table agent_messages drop constraint if exists agent_messages_status_check;
alter table agent_messages add constraint agent_messages_status_check check (status in ('new', 'pending_answer', 'answered', 'consumed', 'confirmed', 'declined', 'failed'));
create index if not exists agent_messages_workspace on agent_messages (workspace_id, created_at);

-- What the assistant did (done), wants the owner to confirm (proposed), or could not do (failed). The reply shown
-- to the owner reports only these rows, never the model's own claim.
create table if not exists assistant_actions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  project_id uuid references projects(id) on delete cascade,
  message_id uuid references agent_messages(id) on delete cascade,
  type text not null,
  args jsonb not null default '{}'::jsonb,
  summary text not null,
  status text not null default 'proposed' check (status in ('proposed', 'done', 'declined', 'failed')),
  result text,
  link text,
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);
create index if not exists assistant_actions_message on assistant_actions (message_id);
create index if not exists assistant_actions_open on assistant_actions (workspace_id, status, created_at);

-- Same lock as 0007 for the new table (no-op on a plain local Postgres).
alter table assistant_actions enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on table public.assistant_actions from anon, authenticated';
  end if;
end $$;
