-- Find a research run's events (web searches, results) without scanning the whole log: used by the status check and the
-- run's activity. Additive only.
create index if not exists agent_events_run_type on agent_events (run_id, type);
