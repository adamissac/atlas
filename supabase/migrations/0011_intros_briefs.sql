-- An email asking someone the owner already knows for an introduction. It is approved and sent like any other email;
-- it is not cold outreach, so the one-initial-per-recipient rule does not apply to it.
alter table email_drafts drop constraint if exists email_drafts_kind_check;
alter table email_drafts add constraint email_drafts_kind_check check (kind in ('initial','follow_up','reply','intro'));

-- A short brief, written when someone replies yes: who they are, how the owner connects, what to ask. One per conversation.
create table if not exists meeting_briefs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  project_id uuid references projects(id) on delete set null,
  contact_id uuid references contacts(id) on delete set null,
  thread_id uuid not null references email_threads(id) on delete cascade,
  content jsonb not null,
  created_at timestamptz not null default now(),
  unique (thread_id)
);
create index if not exists meeting_briefs_workspace on meeting_briefs (workspace_id, created_at desc);
alter table meeting_briefs enable row level security;
