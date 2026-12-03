import Link from "next/link";
import { ExternalLink, Library } from "lucide-react";
import * as core from "@atlas/core";
import { Badge, Card, Empty, Input, PageHeader, Select, Table, td, th } from "@/components/ui";
import { Submit } from "@/components/action-form";
import { dateTime, host, label, statusTone } from "@/lib/format";
import { requireSession } from "@/lib/session";

export const metadata = { title: "Research library" };

export default async function Research({ searchParams }: { searchParams: Promise<{ q?: string; project?: string; status?: string; kind?: string }> }) {
  const s = await requireSession();
  const sp = await searchParams;
  const sql = core.db();
  const q = sp.q?.trim();
  const [projects, claims, [summary]] = await Promise.all([
    core.listProjects(sql, s.workspaceId, { includeArchived: true }),
    sql`select rc.*, p.title as project_title, c.full_name as contact_name, r.kind, r.title as item_title
      from research_claims rc join projects p on p.id = rc.project_id left join contacts c on c.id = rc.contact_id left join research_items r on r.id = rc.research_item_id
      where rc.workspace_id = ${s.workspaceId}
        ${sp.project ? sql`and rc.project_id = ${sp.project}` : sql``}
        ${sp.status ? sql`and rc.verification_status = ${sp.status}` : sql``}
        ${sp.kind ? sql`and r.kind = ${sp.kind}` : sql``}
        ${q ? sql`and (rc.claim ilike ${"%" + q + "%"} or rc.source_url ilike ${"%" + q + "%"} or c.full_name ilike ${"%" + q + "%"})` : sql``}
      order by rc.retrieved_at desc limit 500`,
    sql`select count(*)::int as total, count(*) filter (where verification_status = 'verified')::int as verified,
      count(*) filter (where verification_status = 'unverified')::int as unverified, count(distinct source_url)::int as sources from research_claims where workspace_id = ${s.workspaceId}`,
  ]);
  return (
    <>
      <PageHeader crumb="Workspace / Research library" title="Research library" sub={`${summary.total} claims from ${summary.sources} sources · ${summary.verified} independently verified · ${summary.unverified} unverified`} />
      <form className="mb-4 flex flex-wrap gap-2" action="/research">
        <Input name="q" defaultValue={q} placeholder="Search claims, sources, people…" className="max-w-sm" />
        <Select name="project" defaultValue={sp.project ?? ""} className="w-52"><option value="">All projects</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}</Select>
        <Select name="status" defaultValue={sp.status ?? ""} className="w-44"><option value="">Any verification</option>{["verified", "partially_verified", "unverified", "rejected"].map((v) => <option key={v} value={v}>{label(v)}</option>)}</Select>
        <Select name="kind" defaultValue={sp.kind ?? ""} className="w-40"><option value="">Any type</option>{["person", "publication", "organization", "opportunity", "note"].map((v) => <option key={v} value={v}>{label(v)}</option>)}</Select>
        <Submit variant="secondary">Filter</Submit>
      </form>
      <Card>
        {!claims.length ? <Empty icon={<Library size={22} />} title="No research yet">Every fact an agent relies on is stored here with its source URL, evidence and verification status.</Empty> : (
          <Table>
            <thead><tr>{["Claim", "About", "Source", "Status", "Project", "Retrieved"].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
            <tbody>
              {claims.map((c) => (
                <tr key={c.id}>
                  <td className={`${td} max-w-md text-xs`}>{c.claim}{c.evidence && <div className="mt-1 text-muted">“{String(c.evidence).slice(0, 240)}”</div>}</td>
                  <td className={`${td} text-xs`}>{c.contact_name ? <Link href={`/contacts?contact=${c.contact_id}`} className="hover:text-accent">{c.contact_name}</Link> : c.item_title ?? "—"}{c.kind && <div className="text-muted">{label(c.kind)}</div>}</td>
                  <td className={`${td} max-w-56 text-xs`}><a href={c.source_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 break-all text-accent">{c.source_title || host(c.source_url)}<ExternalLink size={10} className="shrink-0" /></a></td>
                  <td className={td}><Badge tone={statusTone(c.verification_status)}>{label(c.verification_status)}</Badge>{c.confidence !== null && <div className="mt-1 text-[11px] text-muted">conf. {Number(c.confidence).toFixed(2)}</div>}</td>
                  <td className={`${td} text-xs`}><Link href={`/projects/${c.project_id}?tab=research`} className="hover:text-accent">{c.project_title}</Link></td>
                  <td className={`${td} text-xs text-muted`}>{dateTime(c.retrieved_at)}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    </>
  );
}
