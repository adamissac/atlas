-- "Done" on a conversation: it stops counting as waiting on the owner until someone writes again. Additive only.
alter table email_threads add column if not exists done_at timestamptz;
