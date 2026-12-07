-- What the last few mailbox checks did (when, how many messages looked at, how many kept, any error), so Inbox can show
-- that mail is really being read. Additive only.
alter table email_sync_state add column if not exists recent_checks jsonb not null default '[]'::jsonb;
