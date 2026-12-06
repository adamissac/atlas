-- "New chat" in Ask Atlas: earlier messages are kept but leave the visible conversation and the model's context.
alter table agent_messages add column if not exists archived_at timestamptz;

-- A question that never got an answer (the old per-project chat left these behind on a provider error) must not
-- show "working on it" for ever: mark it failed so the panel offers "Ask again".
update agent_messages set status = 'failed' where role = 'user' and kind = 'chat' and status = 'new' and created_at < now() - interval '1 hour';
