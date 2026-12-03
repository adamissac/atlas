-- One row per installation (= per database). agent_host_id identifies this installation to OpenAI's
-- Sign in with ChatGPT as `ext_agent_host_id`; it is chosen once, before the first sign-in, and never changes.
create table if not exists installation (
  singleton boolean primary key default true check (singleton),
  id uuid not null default gen_random_uuid(),
  agent_host_id text not null default ('urn:uuid:' || gen_random_uuid()::text),
  created_at timestamptz not null default now()
);
insert into installation default values on conflict do nothing;

-- Sign in with ChatGPT credentials live in ai_connections (provider 'chatgpt'), encrypted.
alter table ai_connections drop constraint if exists ai_connections_provider_check;
alter table ai_connections add constraint ai_connections_provider_check check (provider in ('codex_local','openai_api','simulated','chatgpt'));

-- Pending OAuth attempts keep their nonce, client id and exact redirect URI.
alter table oauth_states add column if not exists meta jsonb not null default '{}'::jsonb;
