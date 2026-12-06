import type { Db } from "../db/client";

/** Spreadsheet view of a project. The database stays authoritative; exports are snapshots. */
export const TRACKER_COLUMNS = [
  ["contact_name", "Contact name"], ["institution", "Institution"], ["department", "Department"], ["role", "Role"], ["email", "Email"],
  ["email_verified", "Email verified"], ["research_interests", "Research interests"], ["publication", "Relevant publication"],
  ["publication_url", "Publication link"], ["research_summary", "Research summary"], ["alignment_score", "Alignment score"],
  ["verification_status", "Verification status"], ["eligibility", "Eligibility"], ["remote", "Remote availability"],
  ["opportunity", "Opportunity type"], ["outreach_status", "Outreach status"], ["draft_date", "Draft date"], ["sent_date", "Sent date"],
  ["subject", "Subject"], ["email_body", "Email body"], ["attachments", "Attachments"], ["email_account", "Email account"],
  ["provider_message_id", "Provider message ID"], ["thread_link", "Thread link"], ["response_status", "Response status"],
  ["follow_up_date", "Follow-up date"], ["next_action", "Next action"], ["notes", "Notes"],
] as const;
export type TrackerKey = (typeof TRACKER_COLUMNS)[number][0];

/** One person in a project with everything that happened with them. The project page, the exports and Ask Atlas all read this. */
export type TrackerRow = {
  contact_id: string; contact_name: string; institution: string | null; department: string | null; role: string | null; email: string | null; email_verified: boolean | null; email_source: string | null;
  research_interests: string | null; publication: string | null; publication_url: string | null; research_summary: string | null; alignment_score: number | null; alignment: string | null;
  verification_status: string | null; eligibility: string | null; remote: string | null; opportunity: string | null; outreach_status: string; updated_at: Date;
  draft_id: string | null; draft_status: string | null; thread_id: string | null; draft_date: Date | null; sent_date: Date | null; subject: string | null; email_body: string | null;
  attachments: string | null; email_account: string | null; provider_message_id: string | null; provider_thread_id: string | null; response_status: string | null;
  follow_up_date: Date | null; next_action: string | null; notes: string | null; remind_on: string | null; thread_link: string | null;
};

export async function trackerRows(sql: Db, workspaceId: string, projectId: string): Promise<TrackerRow[]> {
  const rows = await sql<Omit<TrackerRow, "thread_link">[]>`
    select c.id as contact_id, c.full_name as contact_name, o.name as institution, c.department, c.role,
      (select a.email from contact_email_addresses a where a.contact_id = c.id order by a.verified desc limit 1) as email,
      (select bool_or(a.verified) from contact_email_addresses a where a.contact_id = c.id) as email_verified,
      (select a.source_url from contact_email_addresses a where a.contact_id = c.id order by a.verified desc limit 1) as email_source,
      array_to_string(c.research_interests, '; ') as research_interests,
      pub.title as publication, pub.url as publication_url, person.summary as research_summary, pc.relevance_score as alignment_score,
      person.verification_status, pc.eligibility, pc.remote_availability as remote, pc.opportunity_type as opportunity, pc.status as outreach_status,
      d.id as draft_id, d.status as draft_status, pc.updated_at as updated_at, pc.alignment as alignment,
      (select t.id from email_threads t where t.provider_thread_id = s.provider_thread_id and t.account_id = s.email_account_id limit 1) as thread_id,
      d.created_at as draft_date, s.sent_at as sent_date, v.subject, v.body_text as email_body,
      (select string_agg(filename, ', ') from draft_attachments da where da.draft_version_id = v.id) as attachments,
      ea.email as email_account, s.provider_message_id, s.provider_thread_id,
      (select m.classification from email_messages m join email_threads t on t.id = m.thread_id where t.provider_thread_id = s.provider_thread_id and t.account_id = s.email_account_id and m.direction = 'inbound' order by m.sent_at desc limit 1) as response_status,
      (select f.due_at from follow_up_tasks f where f.original_draft_id = d.id and f.status = 'pending') as follow_up_date,
      pc.next_action, pc.notes, pc.remind_on::text as remind_on
    from project_contacts pc
    join contacts c on c.id = pc.contact_id
    left join organizations o on o.id = c.organization_id
    left join lateral (select * from research_items r where r.project_id = pc.project_id and r.contact_id = c.id and r.kind = 'person' order by created_at limit 1) person on true
    left join lateral (select * from research_items r where r.project_id = pc.project_id and r.contact_id = c.id and r.kind = 'publication' order by created_at limit 1) pub on true
    left join lateral (select * from email_drafts d where d.project_id = pc.project_id and d.contact_id = c.id and d.kind = 'initial' order by created_at desc limit 1) d on true
    left join draft_versions v on v.draft_id = d.id and v.version = d.current_version
    left join lateral (select * from sent_messages s where s.draft_id = d.id limit 1) s on true
    left join email_accounts ea on ea.id = s.email_account_id
    where pc.project_id = ${projectId} and c.workspace_id = ${workspaceId}
    order by pc.relevance_score desc nulls last, c.full_name`;
  return rows.map((r) => ({ ...r, thread_link: r.provider_thread_id ? `https://mail.google.com/mail/?authuser=${encodeURIComponent(r.email_account ?? "")}#all/${r.provider_thread_id}` : null }));
}

/** Push a pending follow-up back, or call it off. Returns false when there was no pending follow-up for that person in that project. */
export async function adjustFollowUp(sql: Db, workspaceId: string, projectId: string, contactId: string, op: "snooze" | "cancel", days = 7) {
  const rows = op === "snooze"
    ? await sql`update follow_up_tasks set due_at = greatest(due_at, now()) + ${`${Math.min(90, Math.max(1, Math.round(days)))} days`}::interval
        where workspace_id = ${workspaceId} and project_id = ${projectId} and contact_id = ${contactId} and status = 'pending' returning id`
    : await sql`update follow_up_tasks set status = 'cancelled', cancel_reason = 'You chose not to follow up'
        where workspace_id = ${workspaceId} and project_id = ${projectId} and contact_id = ${contactId} and status = 'pending' returning id`;
  return rows.length > 0;
}

/** Marks several results of one workspace at once. Ids that are not this workspace's results are simply not touched. Returns how many changed. */
export async function markResults(sql: Db, workspaceId: string, ids: string[], status: "new" | "interested" | "applied" | "dismissed") {
  const clean = [...new Set(ids)].filter((i) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(i)).slice(0, 500);
  if (!clean.length) return 0;
  const rows = await sql`update research_items set user_status = ${status} where workspace_id = ${workspaceId} and kind in ('finding', 'opportunity') and id in ${sql(clean)} returning id`;
  return rows.length;
}

const cell = (v: unknown) => (v instanceof Date ? v.toISOString() : v === null || v === undefined ? "" : String(v));

type Columns = readonly (readonly [string, string])[];

/** Research / Opportunities results as rows. */
export const RESULT_COLUMNS = [
  ["title", "Title"], ["organization", "Organization"], ["deadline", "Deadline"], ["location", "Location"], ["eligibility", "Eligibility"],
  ["summary", "Summary"], ["url", "Source"], ["evidence", "Quoted evidence"], ["verification_status", "Verification"], ["check", "Check detail"],
  ["user_status", "Your status"], ["found_at", "Found"],
] as const;

export async function resultRows(sql: Db, workspaceId: string, projectId: string) {
  return sql`select title, data->>'organization' as organization, data->>'deadline' as deadline, data->>'location' as location,
      data->>'eligibility' as eligibility, summary, url, data->>'evidence' as evidence, verification_status, data->>'check' as check,
      user_status, created_at as found_at
    from research_items where workspace_id = ${workspaceId} and project_id = ${projectId} and kind in ('finding','opportunity')
    order by (data->>'deadline') nulls last, created_at`;
}

export function toCsv(rows: Record<string, unknown>[], columns: Columns = TRACKER_COLUMNS) {
  const esc = (s: string) => {
    const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s; // prevent CSV formula injection
    return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const head = columns.map(([, l]) => esc(l)).join(",");
  return [head, ...rows.map((r) => columns.map(([k]) => esc(cell(r[k]))).join(","))].join("\r\n");
}

export async function toXlsx(rows: Record<string, unknown>[], sheetName = "Tracker", columns: Columns = TRACKER_COLUMNS): Promise<Buffer> {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(sheetName.slice(0, 31).replace(/[\\/?*[\]:]/g, " "));
  ws.columns = columns.map(([k, l]) => ({ header: l, key: k, width: Math.min(60, Math.max(12, l.length + 4)) }));
  ws.getRow(1).font = { bold: true };
  ws.views = [{ state: "frozen", ySplit: 1 }];
  for (const r of rows) ws.addRow(Object.fromEntries(columns.map(([k]) => [k, r[k] instanceof Date ? r[k] : r[k] === null ? "" : String(r[k] ?? "")])));
  return Buffer.from(await wb.xlsx.writeBuffer());
}
