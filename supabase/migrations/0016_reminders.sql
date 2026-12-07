-- Reminders about anything ("follow up on the refund next friday", "scholarship due the 15th"), not only about a person in
-- a project. Optional links to a project, person, conversation or email. Shown on Home when due. Additive only.
create table if not exists reminders (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  text text not null check (length(text) between 1 and 500),
  due_on date not null,
  repeat text check (repeat in ('weekly', 'monthly')),
  status text not null default 'open' check (status in ('open', 'done')),
  project_id uuid references projects(id) on delete cascade,
  contact_id uuid references contacts(id) on delete set null,
  thread_id uuid references email_threads(id) on delete set null,
  source text not null default 'manual',
  created_at timestamptz not null default now(),
  done_at timestamptz
);
create index if not exists reminders_due on reminders (workspace_id, status, due_on);
alter table reminders enable row level security;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on table public.reminders from anon, authenticated';
  end if;
end $$;
