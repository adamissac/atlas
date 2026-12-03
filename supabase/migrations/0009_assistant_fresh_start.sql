-- "New chat" in Ask Atlas: earlier messages are kept but leave the visible conversation and the model's context.
alter table agent_messages add column if not exists archived_at timestamptz;
