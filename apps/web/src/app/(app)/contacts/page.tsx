import Link from "next/link";
import { ExternalLink, Users } from "lucide-react";
import * as core from "@atlas/core";
import { markEmailVerifiedAction, mergeContactsAction, suppressContactAction, updateContactNoteAction } from "@/app/actions";
import { ActionForm, Submit } from "@/components/action-form";
import { Badge, Card, CardHeader, cn, Empty, Input, PageHeader, SectionTabs, Select, Split, Table, td, th, wideOnly } from "@/components/ui";
import { ago, dateTime, label, statusTone } from "@/lib/format";
import { requireSession } from "@/lib/session";

export const metadata = { title: "Contacts" };

const PAGE = 100;

export default async function Contacts({ searchParams }: { searchParams: Promise<{ q?: string; contact?: string; project?: string; n?: string }> }) {
  const s = await requireSession();
  const sp = await searchParams;
  const sql = core.db();
  const filter = { q: sp.q?.trim() || undefined, projectId: sp.project || undefined };
  const n = Math.min(500, Math.max(PAGE, Number(sp.n) || PAGE));
  const [rows, total, projects] = await Promise.all([core.listContacts(sql, s.workspaceId, { ...filter, limit: n }), core.countContacts(sql, s.workspaceId, filter), core.listProjects(sql, s.workspaceId, { includeArchived: true })]);
  const more = `/contacts?${new URLSearchParams({ ...(sp.q ? { q: sp.q } : {}), ...(sp.project ? { project: sp.project } : {}), ...(sp.contact ? { contact: sp.contact } : {}), n: String(n + PAGE) })}`;
  return (
    <>
      <PageHeader title="Library" />
      <SectionTabs section="library" active="/contacts" />
      <form className="mb-4 flex flex-wrap gap-2" action="/contacts">
        <Input name="q" defaultValue={sp.q} placeholder="Search name, organization or email" className="sm:max-w-sm" />
        <Select name="project" aria-label="Project" defaultValue={sp.project ?? ""} className="min-w-0 flex-1 sm:w-56 sm:flex-none"><option value="">All projects</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}</Select>
        <Submit variant="secondary">Filter</Submit>
      </form>
      <Split picked={!!sp.contact} back={`/contacts?${new URLSearchParams({ ...(sp.q ? { q: sp.q } : {}), ...(sp.project ? { project: sp.project } : {}) })}`} cols="xl:grid-cols-[minmax(0,1fr)_480px]" list={
        <Card>
          {!rows.length ? <Empty icon={<Users size={22} />} title="No contacts">People the AI finds show up here.</Empty> : (
            <Table>
              <thead><tr>{["Name", "Organization", "Email", "Projects", "Sent", "Verified"].map((h, i) => <th key={h} className={cn(th, i !== 0 && i !== 2 && wideOnly)}>{h}</th>)}</tr></thead>
              <tbody>
                {rows.map((c) => (
                  <tr key={c.id} className={cn("hover:bg-panel-2", c.id === sp.contact && "bg-panel-2")}>
                    <td className={td}><Link href={`/contacts?${new URLSearchParams({ ...(sp.q ? { q: sp.q } : {}), ...(sp.project ? { project: sp.project } : {}), contact: c.id })}`} className="font-medium hover:text-accent">{c.full_name}</Link><div className="text-xs text-muted">{c.role ?? ""}</div></td>
                    <td className={`${td} ${wideOnly} text-xs`}>{c.organization ?? "—"}</td>
                    <td className={`${td} text-xs`}>{c.emails?.[0] ?? "—"}{c.suppressed && <Badge tone="err" className="ml-1">do not contact</Badge>}</td>
                    <td className={`${td} ${wideOnly} text-xs text-muted`}>{(c.projects ?? []).join(", ") || "—"}</td>
                    <td className={`${td} ${wideOnly} tabular-nums`}>{c.sent_count}</td>
                    <td className={`${td} ${wideOnly} text-xs text-muted`}>{ago(c.last_verified_at)}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
          {total > rows.length && (
            <p className="border-t border-line px-4 py-3 text-xs text-muted">
              Showing {rows.length} of {total.toLocaleString()}.{" "}
              {n < 500 ? <Link href={more} className="text-accent underline">Show {Math.min(PAGE, total - rows.length)} more</Link> : "Search to find the others."}
            </p>
          )}
        </Card>
      } detail={sp.contact && <ContactDetail ws={s.workspaceId} id={sp.contact} />} />
    </>
  );
}

async function ContactDetail({ ws, id }: { ws: string; id: string }) {
  const others = await core.likelyDuplicates(core.db(), ws, id);
  const sql = core.db();
  const [c] = await sql`select c.*, o.name as organization from contacts c left join organizations o on o.id = c.organization_id where c.id = ${id} and c.workspace_id = ${ws}`;
  if (!c) return <Card><Empty title="Contact not found" /></Card>;
  const [emails, links, sent, claims, suppressions] = await Promise.all([
    sql`select * from contact_email_addresses where contact_id = ${id} order by verified desc`,
    sql`select pc.*, p.title from project_contacts pc join projects p on p.id = pc.project_id where pc.contact_id = ${id}`,
    sql`select s.*, p.title from sent_messages s left join projects p on p.id = s.project_id where s.contact_id = ${id} order by sent_at desc`,
    sql`select * from research_claims where contact_id = ${id} order by retrieved_at desc limit 30`,
    sql`select s.* from contact_suppressions s join contact_email_addresses a on a.email_normalized = s.email_normalized where a.contact_id = ${id} and s.workspace_id = ${ws}`,
  ]);
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader title={c.full_name} sub={[c.role, c.department, c.organization].filter(Boolean).join(" · ")} />
        <div className="space-y-3 p-4 text-xs">
          {c.profile_url && <a href={c.profile_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-accent">{c.profile_url}<ExternalLink size={10} /></a>}
          {c.research_interests?.length > 0 && <p className="text-muted">Interests: {c.research_interests.join(", ")}</p>}
          {c.aliases?.length > 0 && <p className="text-muted">Also known as: {c.aliases.join(", ")}</p>}
          <div className="space-y-2">
            {emails.map((e) => (
              <div key={e.id} className="rounded-md border border-line p-2">
                <div className="flex flex-wrap items-center gap-2"><span className="font-medium">{e.email}</span><Badge tone={e.verified ? "ok" : "warn"}>{e.verified ? "verified" : "unverified"}</Badge>{suppressions.some((x) => x.email_normalized === e.email_normalized) && <Badge tone="err">do not contact</Badge>}</div>
                {e.source_url && <a href={e.source_url} target="_blank" rel="noreferrer" className="mt-0.5 block truncate text-muted hover:text-accent">source: {e.source_url}</a>}
                <div className="mt-2 flex flex-wrap gap-2">
                  {!e.verified && (
                    <ActionForm action={markEmailVerifiedAction} hidden={{ email: e.email }} className="flex min-w-0 flex-1 gap-2">
                      <Input name="sourceUrl" placeholder="Source URL where you confirmed it" className="min-w-0 flex-1" />
                      <Submit variant="secondary">Mark verified</Submit>
                    </ActionForm>
                  )}
                  {!suppressions.some((x) => x.email_normalized === e.email_normalized) && (
                    <ActionForm action={suppressContactAction} hidden={{ email: e.email }} confirm={`Never contact ${e.email} again from any project?`}>
                      <Submit variant="ghost">Do not contact</Submit>
                    </ActionForm>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      </Card>
      {links.map((l) => (
        <Card key={l.project_id} className="p-4 text-xs">
          <div className="mb-2 flex items-center gap-2"><Link href={`/projects/${l.project_id}?tab=contacts`} className="text-[13px] font-medium hover:text-accent">{l.title}</Link><Badge tone={statusTone(l.status)}>{label(l.status)}</Badge>{l.relevance_score !== null && <span className="text-muted">relevance {l.relevance_score}</span>}</div>
          {l.alignment && <p className="mb-2 text-muted">{l.alignment}</p>}
          <ActionForm action={updateContactNoteAction} hidden={{ projectId: l.project_id, contactId: id }} className="space-y-1.5">
            <Input name="nextAction" defaultValue={l.next_action ?? ""} placeholder="Next action" />
            <Input name="notes" defaultValue={l.notes ?? ""} placeholder="Notes" />
            <Submit variant="secondary">Save</Submit>
          </ActionForm>
        </Card>
      ))}
      <Card>
        <CardHeader title="Outreach history" />
        <ul className="divide-y divide-line text-xs">
          {sent.map((m) => <li key={m.id} className="px-4 py-2">{dateTime(m.sent_at)} · {m.subject} <span className="text-muted">· {m.source === "historical" ? "found in mailbox history" : m.title ?? "Atlas"}</span></li>)}
          {!sent.length && <li className="px-4 py-2 text-muted">No emails sent to this contact.</li>}
        </ul>
      </Card>
      {claims.length > 0 && (
        <Card>
          <CardHeader title="Research claims" />
          <ul className="space-y-2 p-4 text-xs">{claims.map((x) => <li key={x.id}><Badge tone={statusTone(x.verification_status)}>{label(x.verification_status)}</Badge> {x.claim} <a href={x.source_url} target="_blank" rel="noreferrer" className="text-muted underline hover:text-accent">source</a></li>)}</ul>
        </Card>
      )}
      {others.length > 0 && (
        <Card className="p-4">
          <div className="mb-2 text-[13px] font-semibold">Merge a duplicate into this contact</div>
          <p className="mb-2 text-xs text-muted">People with the same last name or organization.</p>
          <ActionForm action={mergeContactsAction} hidden={{ into: id }} confirm="Merge the selected contact into this one? Its emails, projects and history move here." className="flex gap-2">
            <Select name="from" aria-label="Person to merge into this one" className="flex-1">{others.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</Select>
            <Submit variant="secondary">Merge</Submit>
          </ActionForm>
        </Card>
      )}
    </div>
  );
}
