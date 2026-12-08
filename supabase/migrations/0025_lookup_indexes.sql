-- Lookups every page makes, which had no index and so read whole tables once a mailbox or project grew (B20, measured
-- with 2,000 fictional people and 4,000 conversations: Inbox and the reply count took 2-5 s). Additive only: indexes,
-- no data changes. Each one names the query it serves.

-- A conversation's messages, newest first: the Inbox list, the "replies waiting" count on every page, the tracker's
-- answer column, a project's recent replies.
create index if not exists email_messages_thread_sent on email_messages (thread_id, sent_at desc);
-- "Is a reply already being written for this conversation?" (Inbox, the replies-waiting count).
create index if not exists email_drafts_reply_to_thread on email_drafts (reply_to_thread_id) where reply_to_thread_id is not null;
-- A person's emails in a project (the tracker, the people list, duplicate checks).
create index if not exists email_drafts_project_contact on email_drafts (project_id, contact_id, kind, created_at desc);
-- A project's conversations (project overview, Inbox filtered by project).
create index if not exists thread_project_links_project on thread_project_links (project_id);
-- Where an email went and what came back (tracker, follow-ups, a person's history).
create index if not exists sent_messages_draft on sent_messages (draft_id) where draft_id is not null;
create index if not exists sent_messages_thread on sent_messages (email_account_id, provider_thread_id);
create index if not exists sent_messages_contact on sent_messages (contact_id) where contact_id is not null;
-- A person's addresses, their research and their projects (tracker, People page).
create index if not exists contact_email_addresses_contact on contact_email_addresses (contact_id);
create index if not exists research_items_contact on research_items (project_id, contact_id, kind, created_at);
create index if not exists project_contacts_contact on project_contacts (contact_id);
-- Inbox order.
create index if not exists email_threads_workspace_last on email_threads (workspace_id, last_message_at desc nulls last);
