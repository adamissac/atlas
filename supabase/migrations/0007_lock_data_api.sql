-- When the database is on Supabase, lock every table against the Data API (PostgREST/GraphQL). Atlas never reads
-- tables from the browser: the web server and the worker connect as the table owner. RLS with no policies means
-- the anon/authenticated roles see nothing even if a grant slips in later. No-op on a plain local Postgres.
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
