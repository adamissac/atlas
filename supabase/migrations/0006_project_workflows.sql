-- Project workflows. Outreach is the people → verified email → draft flow. Research and Opportunities
-- collect sourced results (research_items) without a contact schema, email account or drafts.
alter table projects add column if not exists workflow text not null default 'outreach';
alter table projects drop constraint if exists projects_workflow_check;
alter table projects add constraint projects_workflow_check check (workflow in ('outreach', 'research', 'opportunities'));

alter table research_items drop constraint if exists research_items_kind_check;
alter table research_items add constraint research_items_kind_check
  check (kind in ('person', 'publication', 'organization', 'opportunity', 'note', 'finding'));
-- Dedupe key for results (normalized source URL); the user's own tracking state for an opportunity.
alter table research_items add column if not exists key text;
alter table research_items add column if not exists user_status text
  check (user_status in ('new', 'interested', 'applied', 'dismissed'));
create unique index if not exists research_items_result_key on research_items (project_id, kind, key) where key is not null;

alter table discovery_frontier drop constraint if exists discovery_frontier_kind_check;
alter table discovery_frontier add constraint discovery_frontier_kind_check check (kind in ('institution', 'lab', 'query', 'source'));
