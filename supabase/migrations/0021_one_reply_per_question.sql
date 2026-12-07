-- One answer per Ask Atlas question: if two attempts answer the same message at once (a job whose lease ran out while it
-- was still working), only the first reply is kept and the second attempt carries on from it, so actions can't run twice.
-- Only replies written from now on are covered, so older duplicates (if any) are left untouched instead of deleted.
create unique index if not exists agent_messages_one_reply on agent_messages ((context->>'reply_to'))
  where role = 'agent' and context ? 'reply_to' and created_at >= '2026-12-07';
