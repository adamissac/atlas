-- A date on which the owner wants to be reminded about a person in a project. Shown on Home when it arrives. Nothing is sent.
alter table project_contacts add column if not exists remind_on date;
