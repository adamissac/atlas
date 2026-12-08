// Generated list of every migration this code expects, in order. `pnpm test` checks it matches supabase/migrations;
// when you add a migration file, add its name here too.
export const MIGRATIONS = [
  "0001_init.sql",
  "0002_remediation.sql",
  "0003_chatgpt_signin.sql",
  "0004_google_client.sql",
  "0005_installation_guard.sql",
  "0006_project_workflows.sql",
  "0007_lock_data_api.sql",
  "0008_assistant.sql",
  "0009_assistant_fresh_start.sql",
  "0010_reminders.sql",
  "0011_intros_briefs.sql",
  "0012_assistant_safety.sql",
  "0013_document_privacy.sql",
  "0014_memory_supersession.sql",
  "0015_intro_target.sql",
  "0016_reminders.sql",
  "0017_monitoring.sql",
  "0018_home_digest.sql",
  "0019_budget_reservations.sql",
  "0020_thread_done.sql",
  "0021_one_reply_per_question.sql",
  "0022_mail_checks.sql",
  "0023_events_by_run.sql",
  "0024_standalone_email.sql",
  "0025_lookup_indexes.sql",
  "0026_reply_to.sql",
  "0027_atlas_intelligence_tasks.sql",
] as const;

/** The newest migration this code needs. */
export const SCHEMA_HEAD: string = MIGRATIONS[MIGRATIONS.length - 1];
