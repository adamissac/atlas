-- Paid AI calls reserve their likely cost before they run (usage_source 'reserved'), so two calls at once can't both
-- pass the budget check and overshoot it. The row is settled to the real figure after the call, or removed if it
-- failed. A reservation left by a crash stops counting after an hour. Additive only.
alter table usage_records drop constraint if exists usage_records_usage_source_check;
alter table usage_records add constraint usage_records_usage_source_check check (usage_source in ('provider_reported', 'application_estimated', 'unavailable', 'reserved'));
