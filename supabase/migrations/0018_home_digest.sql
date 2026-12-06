-- Home says what happened since the owner was last there. home_seen_at moves on each visit after a 30-minute gap;
-- digest_from keeps the visit before, so refreshing Home doesn't empty the summary. Additive only.
alter table workspaces add column if not exists home_seen_at timestamptz;
alter table workspaces add column if not exists digest_from timestamptz;
