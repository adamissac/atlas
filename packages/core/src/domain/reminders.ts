import type { Db } from "../db/client";
import { isCalendarDate } from "./normalize";

/**
 * Reminders about anything, with an optional link to a project, person or conversation. A date, not a time: Atlas shows
 * it on Home from that day until it is done or snoozed. "weekly"/"monthly" comes back after Done. No notifications are
 * sent anywhere else; Home and Ask Atlas are where it shows.
 */
export type Reminder = { id: string; text: string; due_on: string; repeat: "weekly" | "monthly" | null; status: string; project_id: string | null; contact_id: string | null; thread_id: string | null };

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export async function addReminder(sql: Db, workspaceId: string, r: { text: string; dueOn: string; repeat?: "weekly" | "monthly" | null; projectId?: string | null; contactId?: string | null; threadId?: string | null; source?: string }) {
  const text = r.text.trim().replace(/\s+/g, " ").slice(0, 500);
  if (!text) throw new Error("Say what to be reminded about.");
  if (!DAY.test(r.dueOn) || !isCalendarDate(r.dueOn)) throw new Error("Atlas didn't get the date. Say it like “next friday” or “march 3”.");
  const [same] = await sql`select id from reminders where workspace_id = ${workspaceId} and status = 'open' and lower(text) = lower(${text}) and due_on = ${r.dueOn}`;
  if (same) return same.id as string; // said twice: one reminder
  const [x] = await sql`insert into reminders (workspace_id, text, due_on, repeat, project_id, contact_id, thread_id, source)
    values (${workspaceId}, ${text}, ${r.dueOn}, ${r.repeat ?? null}, ${r.projectId ?? null}, ${r.contactId ?? null}, ${r.threadId ?? null}, ${r.source ?? "manual"}) returning id`;
  return x.id as string;
}

/** Open reminders due today or earlier, oldest first. "Today" is the database's date (UTC on Supabase), like the rest of Atlas. */
export async function dueReminders(sql: Db, workspaceId: string, today?: string) {
  return sql<Reminder[]>`select id, text, to_char(due_on, 'YYYY-MM-DD') as due_on, repeat, status, project_id, contact_id, thread_id from reminders
    where workspace_id = ${workspaceId} and status = 'open' and due_on <= ${today ?? sql`current_date`} order by due_on, created_at limit 20`;
}

export async function upcomingReminders(sql: Db, workspaceId: string, limit = 20) {
  return sql<Reminder[]>`select id, text, to_char(due_on, 'YYYY-MM-DD') as due_on, repeat, status, project_id, contact_id, thread_id from reminders
    where workspace_id = ${workspaceId} and status = 'open' order by due_on, created_at limit ${limit}`;
}

/** Done. A repeating one comes back a week or a month after its date (not after today, so it keeps its weekday). */
export async function completeReminder(sql: Db, workspaceId: string, id: string) {
  const [r] = await sql`update reminders set status = 'done', done_at = now() where id = ${id} and workspace_id = ${workspaceId} and status = 'open' returning *`;
  if (r?.repeat) {
    let next = await sql`select (${r.due_on}::date + ${r.repeat === "weekly" ? "7 days" : "1 month"}::interval)::date as d`;
    // Already well past (it was ignored for weeks): next one from today, keeping the step.
    while (new Date(next[0].d) < new Date(Date.now() - 86_400_000)) next = await sql`select (${next[0].d}::date + ${r.repeat === "weekly" ? "7 days" : "1 month"}::interval)::date as d`;
    await sql`insert into reminders (workspace_id, text, due_on, repeat, project_id, contact_id, thread_id, source)
      values (${workspaceId}, ${r.text}, ${next[0].d}, ${r.repeat}, ${r.project_id}, ${r.contact_id}, ${r.thread_id}, ${r.source})`;
  }
  return !!r;
}

/** Later: moves it to a new date (tomorrow, next week…). */
export async function snoozeReminder(sql: Db, workspaceId: string, id: string, until: string) {
  if (!DAY.test(until)) throw new Error("Bad date");
  const r = await sql`update reminders set due_on = ${until} where id = ${id} and workspace_id = ${workspaceId} and status = 'open' returning id`;
  return r.length > 0;
}

export async function deleteReminder(sql: Db, workspaceId: string, id: string) {
  await sql`delete from reminders where id = ${id} and workspace_id = ${workspaceId}`;
}
