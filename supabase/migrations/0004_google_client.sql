-- Google OAuth client imported in the app (the JSON downloaded from Google Cloud), so nobody edits .env.
-- One per workspace; the secret is AES-256-GCM encrypted. A Desktop-app client is a public client (PKCE, loopback redirect).
create table if not exists oauth_clients (
  workspace_id uuid not null references workspaces(id) on delete cascade,
  provider text not null check (provider in ('google')),
  kind text not null check (kind in ('installed','web')),
  client_id text not null,
  encrypted_secret text not null,
  project_id text,
  created_at timestamptz not null default now(),
  primary key (workspace_id, provider)
);
