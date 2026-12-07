-- Newer memory replaces older memory about the same thing. `key` names what a fact or rule is about (e.g. 'fact:gpa',
-- 'rule:length'); confirming a new item with the same key and scope switches the older one off and records which item
-- replaced it, so Memory can show the history and the owner can switch it back. Additive only.
alter table profile_facts add column if not exists key text;
alter table profile_facts add column if not exists superseded_by uuid references profile_facts(id) on delete set null;
alter table profile_facts add column if not exists superseded_at timestamptz;
create index if not exists profile_facts_key on profile_facts (workspace_id, key) where key is not null;
