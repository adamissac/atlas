-- Atlas initial schema.
-- All timestamps are timestamptz (UTC). All application data is scoped by workspace_id.
-- The browser never talks to the database directly: the Next.js server and the worker
-- connect with a server-side role. RLS is enabled on every table with NO policies for the
-- anon/authenticated roles, so Supabase's public API cannot read or write any row.

create extension if not exists pgcrypto;

-- ───────────────────────── identity & workspaces ─────────────────────────
create table workspaces (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  settings jsonb not null default '{}'::jsonb,   -- global spending caps, product name, retention
  created_at timestamptz not null default now()
);

create table users (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  display_name text,
  password_hash text not null,
  created_at timestamptz not null default now()
);

create table workspace_members (
  workspace_id uuid not null references workspaces(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  role text not null default 'owner' check (role in ('owner','member')),
  primary key (workspace_id, user_id)
);

create table sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  token_hash text not null unique,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create table oauth_states (
  state text primary key,
  workspace_id uuid not null references workspaces(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  provider text not null,
  code_verifier text,
  created_at timestamptz not null default now()
);

-- ───────────────────────── profile ─────────────────────────
create table user_profiles (
  workspace_id uuid primary key references workspaces(id) on delete cascade,
  full_name text,
  headline text,
  signature text,
  writing_preferences text,
  updated_at timestamptz not null default now()
);

create table profile_facts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  section text not null check (section in ('personal','education','experience','research','skills','projects','publications','awards','interests','links','other')),
  label text not null,
  value text not null,
  is_private boolean not null default false,
  provenance text not null default 'manual',      -- 'manual' | 'resume:<document_id>'
  status text not null default 'confirmed' check (status in ('confirmed','pending_review')),
  sort_order int not null default 0,
  created_at timestamptz not null default now()
);
create index on profile_facts (workspace_id, section);

-- ───────────────────────── documents ─────────────────────────
create table documents (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  title text not null,
  category text not null default 'other',
  tags text[] not null default '{}',
  is_default_resume boolean not null default false,
  is_default_cv boolean not null default false,
  current_version int not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index documents_one_default_resume on documents (workspace_id) where is_default_resume;
create unique index documents_one_default_cv on documents (workspace_id) where is_default_cv;

create table document_versions (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null references documents(id) on delete cascade,
  version int not null,
  filename text not null,
  mime_type text not null,
  size_bytes bigint not null,
  sha256 text not null,
  storage_key text not null,
  created_at timestamptz not null default now(),
  unique (document_id, version)
);

create table document_extractions (
  document_version_id uuid primary key references document_versions(id) on delete cascade,
  status text not null check (status in ('ok','unsupported','failed')),
  text text,
  error text,
  extracted_at timestamptz not null default now()
);

-- ───────────────────────── projects ─────────────────────────
create table projects (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  title text not null,
  description text,
  type text not null default 'custom',
  objective text not null default '',
  success_criteria text,
  priority text not null default 'normal' check (priority in ('low','normal','high')),
  status text not null default 'draft' check (status in ('draft','active','paused','completed','archived','failed')),
  start_date date,
  deadline date,
  targets jsonb not null default '{}'::jsonb,
  personal_context jsonb not null default '{}'::jsonb,
  email_config jsonb not null default '{}'::jsonb,
  execution_config jsonb not null default '{}'::jsonb,
  current_step text,
  last_activity_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on projects (workspace_id, status);

create table prompt_versions (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references projects(id) on delete cascade,
  version int not null,
  content text not null,
  note text,
  created_at timestamptz not null default now(),
  unique (project_id, version)
);

create table prompt_templates (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  name text not null,
  content text not null,
  created_at timestamptz not null default now()
);

create table project_documents (
  project_id uuid not null references projects(id) on delete cascade,
  document_id uuid not null references documents(id) on delete cascade,
  usage text not null check (usage in ('context','required_attachment','optional_attachment','internal')),
  primary key (project_id, document_id)
);

-- ───────────────────────── contacts ─────────────────────────
create table organizations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  name text not null,
  normalized_name text not null,
  website text,
  created_at timestamptz not null default now(),
  unique (workspace_id, normalized_name)
);

create table contacts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  full_name text not null,
  normalized_name text not null,
  organization_id uuid references organizations(id) on delete set null,
  department text,
  role text,
  website text,
  profile_url text,
  research_interests text[] not null default '{}',
  aliases text[] not null default '{}',
  last_verified_at timestamptz,
  merged_into uuid references contacts(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on contacts (workspace_id, normalized_name);

create table contact_email_addresses (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  contact_id uuid not null references contacts(id) on delete cascade,
  email text not null,
  email_normalized text not null,
  source_url text,
  verified boolean not null default false,
  created_at timestamptz not null default now(),
  unique (workspace_id, email_normalized)          -- one identity per address, globally
);

create table contact_suppressions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  email_normalized text not null,
  reason text not null,
  created_at timestamptz not null default now(),
  unique (workspace_id, email_normalized)
);

create table project_contacts (
  project_id uuid not null references projects(id) on delete cascade,
  contact_id uuid not null references contacts(id) on delete cascade,
  status text not null default 'discovered' check (status in ('discovered','qualified','existing_relationship','drafted','approved','sent','replied','declined','skipped','do_not_contact')),
  relevance_score numeric(5,2),
  alignment text,
  eligibility text,
  remote_availability text,
  opportunity_type text check (opportunity_type in ('confirmed','speculative')),
  next_action text,
  follow_up_at timestamptz,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (project_id, contact_id)
);

-- ───────────────────────── research ─────────────────────────
create table research_items (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  project_id uuid not null references projects(id) on delete cascade,
  contact_id uuid references contacts(id) on delete set null,
  kind text not null check (kind in ('person','publication','organization','opportunity','note')),
  title text not null,
  url text,
  summary text,
  data jsonb not null default '{}'::jsonb,
  confidence numeric(3,2),
  verification_status text not null default 'unverified' check (verification_status in ('verified','partially_verified','unverified','rejected')),
  run_id uuid,
  created_at timestamptz not null default now()
);
create index on research_items (project_id, kind);

create table research_claims (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  project_id uuid not null references projects(id) on delete cascade,
  research_item_id uuid references research_items(id) on delete cascade,
  contact_id uuid references contacts(id) on delete set null,
  claim text not null,
  source_url text not null,
  source_title text,
  evidence text,
  confidence numeric(3,2),
  verification_status text not null default 'unverified' check (verification_status in ('verified','partially_verified','unverified','rejected')),
  retrieved_at timestamptz not null default now()
);
create index on research_claims (project_id, contact_id);

-- ───────────────────────── email accounts & mailbox ─────────────────────────
create table email_accounts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  provider text not null check (provider in ('gmail','outlook','mock')),
  email text not null,
  display_name text,
  encrypted_tokens text,                 -- AES-256-GCM; never sent to the browser or to AI providers
  scopes text[] not null default '{}',
  status text not null default 'connected' check (status in ('connected','reauth_required','error','disconnected')),
  last_error text,
  last_verified_at timestamptz,
  created_at timestamptz not null default now(),
  unique (workspace_id, provider, email)
);

create table email_sync_state (
  account_id uuid primary key references email_accounts(id) on delete cascade,
  history_id text,
  last_full_sync_at timestamptz,
  last_incremental_at timestamptz,
  status text not null default 'idle',
  error text
);

create table email_threads (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  account_id uuid not null references email_accounts(id) on delete cascade,
  provider_thread_id text not null,
  subject text,
  last_message_at timestamptz,
  needs_review boolean not null default false,
  unique (account_id, provider_thread_id)
);

create table email_messages (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  account_id uuid not null references email_accounts(id) on delete cascade,
  thread_id uuid not null references email_threads(id) on delete cascade,
  provider_message_id text not null,
  rfc_message_id text,
  in_reply_to text,
  references_header text,
  from_email text,
  from_name text,
  to_emails text[] not null default '{}',
  cc_emails text[] not null default '{}',
  subject text,
  snippet text,
  body_text text,
  sent_at timestamptz,
  direction text not null check (direction in ('inbound','outbound')),
  is_unread boolean not null default false,
  is_draft boolean not null default false,
  classification text,
  classification_source text,
  attachments jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  unique (account_id, provider_message_id)
);
create index on email_messages (workspace_id, sent_at desc);
create index on email_messages (rfc_message_id);

create table thread_project_links (
  thread_id uuid not null references email_threads(id) on delete cascade,
  project_id uuid not null references projects(id) on delete cascade,
  source text not null check (source in ('provider_thread','message_reference','outreach_record','contact_identity','manual','ai')),
  confidence numeric(3,2) not null default 1,
  created_at timestamptz not null default now(),
  primary key (thread_id, project_id)
);

-- ───────────────────────── drafts, approvals, outbox ─────────────────────────
create table email_drafts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  project_id uuid not null references projects(id) on delete cascade,
  contact_id uuid references contacts(id) on delete set null,
  kind text not null check (kind in ('initial','follow_up','reply')),
  status text not null default 'pending_approval' check (status in ('pending_approval','approved','rejected','queued','sending','sent','uncertain','failed','superseded')),
  current_version int not null default 1,
  recipient_email_normalized text not null,
  reply_to_thread_id uuid references email_threads(id) on delete set null,
  gmail_draft_id text,
  rejection_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- The core duplicate-prevention invariant: at most ONE live initial outreach per address per workspace,
-- across every project, worker and retry.
create unique index email_drafts_one_initial_per_recipient on email_drafts (workspace_id, recipient_email_normalized)
  where kind = 'initial' and status not in ('rejected','superseded','failed');
create index on email_drafts (project_id, status);

create table draft_versions (
  id uuid primary key default gen_random_uuid(),
  draft_id uuid not null references email_drafts(id) on delete cascade,
  version int not null,
  to_email text not null,
  subject text not null,
  body_text text not null,
  content_hash text not null,
  validation jsonb not null default '{}'::jsonb,
  rationale text,
  supporting_claim_ids uuid[] not null default '{}',
  prompt_version int,
  generated_by text not null check (generated_by in ('ai','user')),
  created_at timestamptz not null default now(),
  unique (draft_id, version)
);

create table draft_attachments (
  draft_version_id uuid not null references draft_versions(id) on delete cascade,
  document_version_id uuid not null references document_versions(id) on delete restrict,
  filename text not null,
  mime_type text not null,
  sha256 text not null,
  primary key (draft_version_id, document_version_id)
);

create table email_approvals (
  id uuid primary key default gen_random_uuid(),
  draft_id uuid not null references email_drafts(id) on delete cascade,
  draft_version_id uuid not null references draft_versions(id) on delete cascade,
  content_hash text not null,
  approved_by uuid not null references users(id),
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);

create table outbox_jobs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  draft_id uuid not null references email_drafts(id) on delete cascade,
  draft_version_id uuid not null references draft_versions(id),
  email_account_id uuid not null references email_accounts(id),
  action text not null check (action in ('send','provider_draft')),
  idempotency_key text not null unique,
  status text not null default 'pending' check (status in ('pending','in_progress','succeeded','uncertain','failed','cancelled')),
  attempts int not null default 0,
  rfc_message_id text not null,
  provider_message_id text,
  provider_thread_id text,
  provider_draft_id text,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table sent_messages (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  project_id uuid references projects(id) on delete set null,
  contact_id uuid references contacts(id) on delete set null,
  draft_id uuid references email_drafts(id) on delete set null,
  email_account_id uuid references email_accounts(id) on delete set null,
  to_email_normalized text not null,
  subject text,
  provider_message_id text,
  provider_thread_id text,
  rfc_message_id text,
  source text not null check (source in ('atlas','historical')),
  sent_at timestamptz not null default now()
);
create index on sent_messages (workspace_id, to_email_normalized);
create unique index sent_messages_provider_unique on sent_messages (email_account_id, provider_message_id) where provider_message_id is not null;

create table follow_up_tasks (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  project_id uuid not null references projects(id) on delete cascade,
  contact_id uuid references contacts(id) on delete cascade,
  original_draft_id uuid references email_drafts(id) on delete cascade,
  due_at timestamptz not null,
  status text not null default 'pending' check (status in ('pending','drafted','done','cancelled')),
  cancel_reason text,
  created_at timestamptz not null default now(),
  unique (original_draft_id)
);

-- ───────────────────────── AI execution ─────────────────────────
create table ai_connections (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  provider text not null check (provider in ('codex_local','openai_api','simulated')),
  encrypted_secret text,
  config jsonb not null default '{}'::jsonb,
  status text not null default 'unverified' check (status in ('unverified','connected','error','disconnected')),
  last_verified_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  unique (workspace_id, provider)
);

create table ai_runs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  project_id uuid not null references projects(id) on delete cascade,
  provider text not null,
  model text,
  status text not null default 'queued' check (status in ('queued','running','paused','completed','failed','cancelled')),
  stop_reason text,
  provider_session_id text,
  step_count int not null default 0,
  checkpoint jsonb not null default '{}'::jsonb,
  started_at timestamptz,
  ended_at timestamptz,
  created_at timestamptz not null default now()
);
-- one live run per project
create unique index ai_runs_one_live on ai_runs (project_id) where status in ('queued','running','paused');

create table agent_events (
  id bigserial primary key,
  workspace_id uuid not null references workspaces(id) on delete cascade,
  project_id uuid references projects(id) on delete cascade,
  run_id uuid references ai_runs(id) on delete set null,
  type text not null,
  severity text not null default 'info' check (severity in ('debug','info','warning','error')),
  message text not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index on agent_events (workspace_id, id desc);
create index on agent_events (project_id, id desc);

create table agent_messages (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  project_id uuid not null references projects(id) on delete cascade,
  role text not null check (role in ('user','agent','system')),
  kind text not null default 'chat' check (kind in ('chat','temporary_instruction','permanent_change_request')),
  content text not null,
  status text not null default 'new' check (status in ('new','pending_answer','answered','consumed','confirmed','declined')),
  created_at timestamptz not null default now()
);
create index on agent_messages (project_id, created_at);

create table usage_records (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  project_id uuid references projects(id) on delete set null,
  run_id uuid references ai_runs(id) on delete set null,
  provider text not null,
  model text,
  input_tokens bigint,
  output_tokens bigint,
  cached_tokens bigint,
  reasoning_tokens bigint,
  tool_calls int not null default 0,
  estimated_cost_usd numeric(12,6),
  usage_source text not null check (usage_source in ('provider_reported','application_estimated','unavailable')),
  duration_ms int,
  created_at timestamptz not null default now()
);
create index on usage_records (workspace_id, created_at);

-- ───────────────────────── job queue & workers ─────────────────────────
create table workflow_jobs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  project_id uuid references projects(id) on delete cascade,
  type text not null,
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'queued' check (status in ('queued','running','succeeded','failed','cancelled')),
  priority int not null default 100,
  run_at timestamptz not null default now(),
  attempts int not null default 0,
  max_attempts int not null default 5,
  locked_by text,
  lease_expires_at timestamptz,
  last_error text,
  idempotency_key text unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index workflow_jobs_claim on workflow_jobs (status, run_at, priority);

create table worker_heartbeats (
  worker_id text primary key,
  hostname text,
  mode text,
  version text,
  capabilities jsonb not null default '{}'::jsonb,
  active_jobs int not null default 0,
  started_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now()
);

-- ───────────────────────── misc ─────────────────────────
create table notifications (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  kind text not null,
  title text not null,
  body text,
  link text,
  read_at timestamptz,
  created_at timestamptz not null default now()
);

create table audit_logs (
  id bigserial primary key,
  workspace_id uuid references workspaces(id) on delete cascade,
  user_id uuid references users(id) on delete set null,
  action text not null,
  entity text,
  entity_id text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

-- Enable RLS everywhere (no policies => Supabase anon/authenticated roles get nothing).
do $$
declare t record;
begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('alter table public.%I enable row level security', t.tablename);
  end loop;
end $$;
