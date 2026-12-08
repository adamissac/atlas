-- An email can stand on its own: a reply in a conversation that belongs to no project, or a one-off email the owner asked
-- for ("write a thank-you to my TA"). Such a draft has no project, so it carries its own mailbox (account_id).
-- 'direct' is a one-off email the owner asked for by name; it is not outreach, so the one-initial-per-recipient guard (which
-- covers kind 'initial') does not apply to it. Outreach a project writes keeps its project.
-- Backward compatible: every existing draft keeps its project, and code from before this migration works against it unchanged.
alter table email_drafts alter column project_id drop not null;
alter table email_drafts add column if not exists account_id uuid references email_accounts(id) on delete set null;
alter table email_drafts drop constraint if exists email_drafts_kind_check;
alter table email_drafts add constraint email_drafts_kind_check check (kind in ('initial','follow_up','reply','intro','direct'));
alter table email_drafts drop constraint if exists email_drafts_project_or_standalone;
alter table email_drafts add constraint email_drafts_project_or_standalone check (project_id is not null or kind in ('reply','direct'));
create index if not exists email_drafts_standalone on email_drafts (workspace_id, status) where project_id is null;
