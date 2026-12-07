import Link from "next/link";
import { FileText } from "lucide-react";
import * as core from "@atlas/core";
import { documentAction } from "@/app/actions";
import { ActionButton, ActionForm, Submit } from "@/components/action-form";
import { Uploader } from "@/components/uploader";
import { Badge, Card, CardHeader, cn, Empty, Field, Input, PageHeader, SectionTabs, Select, Split, Table, td, th, wideOnly } from "@/components/ui";
import { ago, bytes, label } from "@/lib/format";
import { requireSession } from "@/lib/session";

export const metadata = { title: "Files" };
const USAGE: Record<string, string> = { required_attachment: "Attached to every email", optional_attachment: "AI can read it", context: "AI can read it", internal: "Private" };
const CATEGORIES = ["resume", "cv", "transcript", "cover_letter", "portfolio", "writing_sample", "research_paper", "project_brief", "spreadsheet", "image", "other"];

export default async function Files({ searchParams }: { searchParams: Promise<{ doc?: string }> }) {
  const s = await requireSession();
  const sp = await searchParams;
  const docs = await core.listDocuments(core.db(), s.workspaceId);
  return (
    <>
      <PageHeader title="Library" />
      <SectionTabs section="library" active="/files" />
      <div className="mb-4"><Uploader label="Drop files here or click to upload (PDF, Word, text, images · up to 20 MB)" /></div>
      <Split picked={!!sp.doc} back="/files" cols="xl:grid-cols-[minmax(0,1fr)_440px]" list={
        <Card>
          {!docs.length ? <Empty icon={<FileText size={22} />} title="No files yet">Start with your résumé.</Empty> : (
            <Table>
              <thead><tr>{["File", "Type", "Size", "Updated"].map((h, i) => <th key={h} className={cn(th, (i === 1 || i === 2) && wideOnly)}>{h}</th>)}</tr></thead>
              <tbody>
                {docs.map((d) => (
                  <tr key={d.id} className={cn("hover:bg-panel-2", d.id === sp.doc && "bg-panel-2")}>
                    <td className={td}>
                      <Link href={`/files?doc=${d.id}`} className="font-medium hover:text-accent">{d.title}</Link>{d.private && <span className="ml-1.5 text-xs text-muted">· private</span>}
                      <div className="flex flex-wrap gap-1 text-[11px] text-muted">{d.is_default_resume && <Badge tone="accent">Main résumé</Badge>}{d.is_default_cv && <Badge tone="accent">Main CV</Badge>}</div>
                    </td>
                    <td className={`${td} ${wideOnly} text-xs`}>{label(d.category)}</td>
                    <td className={`${td} ${wideOnly} text-xs`}>{bytes(Number(d.size_bytes))}</td>
                    <td className={`${td} text-xs text-muted`}>{ago(d.updated_at)}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </Card>
      } detail={sp.doc && <DocDetail ws={s.workspaceId} id={sp.doc} />} />
    </>
  );
}

async function DocDetail({ ws, id }: { ws: string; id: string }) {
  const sql = core.db();
  const [d] = await sql`select * from documents where id = ${id} and workspace_id = ${ws}`;
  if (!d) return <Card><Empty title="File not found" /></Card>;
  const [versions, projects, [text]] = await Promise.all([
    sql`select v.*, x.status as extraction_status from document_versions v left join document_extractions x on x.document_version_id = v.id where v.document_id = ${id} order by version desc`,
    sql`select pd.usage, p.id, p.title from project_documents pd join projects p on p.id = pd.project_id where pd.document_id = ${id}`,
    sql`select x.text from document_versions v join document_extractions x on x.document_version_id = v.id where v.document_id = ${id} and v.version = ${d.current_version}`,
  ]);
  const cur = versions[0];
  const previewable = /^(application\/pdf|image\/|text\/)/.test(cur.mime_type);
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader title={d.title} sub={d.private ? `${cur.filename} · Private: Atlas never reads it. It can still be attached.` : cur.filename} action={<a href={`/api/files/${cur.id}`} className="text-xs text-accent">Download</a>} />
        {previewable && cur.mime_type === "application/pdf" && <iframe src={`/api/files/${cur.id}?inline=1`} className="h-96 w-full border-b border-line" title="Preview" />}
        {previewable && cur.mime_type.startsWith("image/") && <img src={`/api/files/${cur.id}?inline=1`} alt={d.title} className="max-h-96 w-full border-b border-line object-contain" />}
        <div className="space-y-4 p-4">
          <ActionForm action={documentAction} hidden={{ documentId: id, op: "meta" }} className="grid gap-2">
            <Field label="Title"><Input name="title" defaultValue={d.title} /></Field>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Category"><Select name="category" defaultValue={d.category}>{CATEGORIES.map((c) => <option key={c} value={c}>{label(c)}</option>)}</Select></Field>
              <Field label="Tags"><Input name="tags" defaultValue={(d.tags ?? []).join(", ")} /></Field>
            </div>
            <Submit variant="secondary">Save</Submit>
          </ActionForm>
          <div className="flex flex-wrap gap-2">
            {!d.is_default_resume && <ActionButton action={documentAction} hidden={{ documentId: id, op: "default_resume" }} variant="secondary">Make main résumé</ActionButton>}
            {!d.is_default_cv && <ActionButton action={documentAction} hidden={{ documentId: id, op: "default_cv" }} variant="secondary">Make main CV</ActionButton>}
            {d.private
              ? <ActionButton action={documentAction} hidden={{ documentId: id, op: "not_private" }} variant="secondary" title="Atlas may read it again for emails and answers">Let Atlas read it</ActionButton>
              : <ActionButton action={documentAction} hidden={{ documentId: id, op: "private" }} variant="secondary" title="Atlas never reads it, in any project. It can still be attached.">Make private</ActionButton>}
            {text?.text && !d.private && <ActionButton action={documentAction} hidden={{ documentId: id, op: "import_profile" }} variant="secondary" title="Pulls facts into your profile for you to review">Add to my profile</ActionButton>}
            <ActionButton action={documentAction} hidden={{ documentId: id, op: "delete" }} variant="danger" confirm="Delete this file and all its versions?">Delete</ActionButton>
          </div>
          <Uploader replace={id} label="Upload a newer version" compact />
        </div>
      </Card>
      {projects.length > 0 && (
        <Card className="p-4 text-xs">
          <div className="mb-1 font-medium">Used in</div>
          <ul className="space-y-1">{projects.map((p) => <li key={p.id}><Link href={`/projects/${p.id}?tab=setup`} className="hover:text-accent">{p.title}</Link> <span className="text-muted">· {USAGE[p.usage] ?? label(p.usage)}</span></li>)}</ul>
        </Card>
      )}
      {versions.length > 1 && (
        <details className="text-xs"><summary className="cursor-pointer text-muted hover:text-fg">Older versions ({versions.length - 1})</summary>
          <ul className="mt-2 divide-y divide-line rounded-md border border-line">{versions.slice(1).map((v) => <li key={v.id} className="flex justify-between px-3 py-2"><span>v{v.version} · {v.filename} · {bytes(Number(v.size_bytes))}</span><a href={`/api/files/${v.id}`} className="text-accent">Download</a></li>)}</ul>
        </details>
      )}
      {text?.text && !d.private && (
        <details className="text-xs"><summary className="cursor-pointer text-muted hover:text-fg">Text the AI can read</summary>
          <pre className="mt-2 max-h-80 overflow-auto rounded-md border border-line p-3 font-sans whitespace-pre-wrap text-muted">{String(text.text).slice(0, 20000)}</pre>
        </details>
      )}
    </div>
  );
}
