-- Ask Atlas survives a worker crash: an action is recorded as 'running' before it runs, each planned action has a fixed
-- place (seq) in its reply so a retry never runs one twice, and a proposal remembers the exact message it came from.
-- Additive only.

alter table assistant_actions drop constraint if exists assistant_actions_status_check;
alter table assistant_actions add constraint assistant_actions_status_check check (status in ('proposed', 'running', 'done', 'declined', 'failed'));
alter table assistant_actions add column if not exists seq int;
alter table assistant_actions add column if not exists source_message_id uuid references agent_messages(id) on delete set null;
create unique index if not exists assistant_actions_one_per_seq on assistant_actions (message_id, seq) where seq is not null;
