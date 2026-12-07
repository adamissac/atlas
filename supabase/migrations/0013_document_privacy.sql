-- One switch per file: a private file is never read by AI anywhere (prompts, Ask Atlas, résumé facts), in every project.
-- It can still be attached to an email the owner approves. Files already marked private ('internal') in a project become
-- private everywhere, the stricter reading of what the owner chose. Additive only.
alter table documents add column if not exists private boolean not null default false;
update documents d set private = true where not d.private and exists (select 1 from project_documents pd where pd.document_id = d.id and pd.usage = 'internal');
