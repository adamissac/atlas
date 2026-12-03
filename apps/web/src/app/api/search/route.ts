import { db } from "@atlas/core";
import { apiSession } from "@/lib/session";

export async function GET(req: Request) {
  const s = await apiSession();
  if (!s) return Response.json({ items: [] }, { status: 401 });
  const q = (new URL(req.url).searchParams.get("q") ?? "").trim().slice(0, 100);
  if (q.length < 2) return Response.json({ items: [] });
  const like = `%${q}%`;
  const sql = db();
  const [contacts, threads, docs] = await Promise.all([
    sql`select c.id, c.full_name, o.name as org from contacts c left join organizations o on o.id = c.organization_id
      where c.workspace_id = ${s.workspaceId} and c.merged_into is null and (c.full_name ilike ${like} or o.name ilike ${like}
        or exists (select 1 from contact_email_addresses a where a.contact_id = c.id and a.email ilike ${like})) limit 8`,
    sql`select t.id, t.subject from email_threads t where t.workspace_id = ${s.workspaceId} and t.subject ilike ${like} limit 6`,
    sql`select id, title from documents where workspace_id = ${s.workspaceId} and title ilike ${like} limit 5`,
  ]);
  return Response.json({
    items: [
      ...contacts.map((c) => ({ label: `${c.full_name}${c.org ? ` — ${c.org}` : ""}`, hint: "Contact", href: `/contacts?q=${encodeURIComponent(c.full_name)}` })),
      ...threads.map((t) => ({ label: t.subject || "(no subject)", hint: "Conversation", href: `/inbox?thread=${t.id}` })),
      ...docs.map((d) => ({ label: d.title, hint: "File", href: `/files#${d.id}` })),
    ],
  });
}
