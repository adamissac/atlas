-- An intro ask records who it is an intro to, so asking again finds the earlier ask (pending or already sent) by the
-- (person asked, person to meet) pair instead of by a name in the text. Additive only.
alter table email_drafts add column if not exists intro_for_contact_id uuid references contacts(id) on delete set null;
create index if not exists email_drafts_intro_pair on email_drafts (contact_id, intro_for_contact_id) where kind = 'intro';
