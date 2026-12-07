-- Re-check a research project on a schedule ("check weekly for new internships"). The worker's scheduler starts a short
-- run that looks only for results Atlas doesn't have yet, on the same durable queue as everything else. Additive only.
alter table projects add column if not exists monitor_every text check (monitor_every in ('daily', 'weekly'));
alter table projects add column if not exists monitor_next_at timestamptz;
alter table projects add column if not exists monitor_last_at timestamptz;
create index if not exists projects_monitor_due on projects (monitor_next_at) where monitor_every is not null;
