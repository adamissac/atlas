-- Hosted multi-tenant Atlas. Supabase Auth owns sign-in: users.id = auth.users.id, no password hashes,
-- no app session table.
alter table users alter column password_hash drop not null;
update users set password_hash = null;
drop table if exists sessions;

-- Lock every table against the Supabase Data API (PostgREST/GraphQL). The browser never reads tables directly;
-- the server connects as the table owner and scopes every query by workspace_id. RLS with no policies means
-- the anon/authenticated roles see nothing even if a grant slips in later. A test checks every new table too.
do $$
declare t record;
begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('alter table public.%I enable row level security', t.tablename);
  end loop;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on all tables in schema public from anon, authenticated';
    execute 'revoke all on all sequences in schema public from anon, authenticated';
    execute 'alter default privileges in schema public revoke all on tables from anon, authenticated';
    execute 'alter default privileges in schema public revoke all on sequences from anon, authenticated';
  end if;
end $$;
