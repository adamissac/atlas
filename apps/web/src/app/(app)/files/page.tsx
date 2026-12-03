import Link from "next/link";
import { FileText } from "lucide-react";
import * as core from "@atlas/core";
import { documentAction } from "@/app/actions";
import { ActionButton, ActionForm, Submit } from "@/components/action-form";
import { Uploader } from "@/components/uploader";
import { Badge, Card, CardHeader, cn, Empty, Field, Input, PageHeader, Select, Table, td, th } from "@/components/ui";
import { bytes, dateTime, label } from "@/lib/format";
import { requireSession } from "@/lib/session";

export const metadata = { title: "File library" };
const CATEGORIES = ["resume", "cv", "transcript", "cover_letter", "portfolio", "writing_sample", "research_paper", "project_brief", "spreadsheet", "image", "other"];

export default async function Files({ searchParams }: { searchParams: Promise<{ doc?: string }> }) {
  const s = await requireSession();
  const sp = await searchParams;
  const docs = await core.listDocuments(core.db(), s.workspaceId);
  return (
    <>
      <PageHeader crumb="Workspace / File library" title="File library" sub={`Private storage (${core.config.storageDriver === "supabase" ? "Supabase private bucket" : "local disk"}). Files are only sent to an AI provider when a project uses them as context, and only attached to emails you approve.`} />
      <div className="mb-4"><Uploader label="Drop files here or click to upload — PDF, DOCX, TXT, MD, CSV, XLSX, PNG, JPG (max 20 MB)" /></div>
      <div className={cn("grid gap-4", sp.doc && "xl:grid-cols-[1fr_440px]")}>
        <Card>
          {!docs.length ? <Empty icon={<FileText size={22} />} title="No files yet">Upload your résumé first — Atlas can turn it into profile facts you review.</Empty> : (
            <Table>
              <thead><tr>{["File", "Category", "Version", "Size", "Text", "Projects", "Updated"].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
              <tbody>
                {docs.map((d) => (
                  <tr key={d.id} className={cn("hover:bg-panel-2/50", d.id === sp.doc && "bg-accent-soft")}>
                    <td className={td}>
                      <Link href={`/files?doc=${d.id}`} className="font-medium hover:text-accent">{d.title}</Link>
                      <div className="flex flex-wrap gap-1 text-[11px] text-muted">{d.filename}{d.is_default_resume && <Badge tone="accent">default résumé</Badge>}{d.is_default_cv && <Badge tone="accent">default CV</Badge>}</div>
                    </td>
                    <td className={`${td} text-xs`}>{label(d.category)}</td>
                    <td className={`${td} tabular-nums`}>v{d.current_version}</td>
                    <td className={`${td} text-xs`}>{bytes(Number(d.size_bytes))}</td>
                    <td className={td}><Badge tone={d.extraction_status === "ok" ? "ok" : d.extraction_status === "failed" ? "err" : "neutral"}>{d.extraction_status === "ok" ? `${Number(d.extracted_chars).toLocaleString()} chars` : label(d.extraction_status ?? "none")}</Badge></td>
                    <td className={`${td} tabular-nums`}>{d.project_count}</td>
                    <td className={`${td} text-xs text-muted`}>{dateTime(d.updated_at)}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </Card>
        {sp.doc && <DocDetail ws={s.workspaceId} id={sp.doc} />}
      </div>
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
        <CardHeader title={d.title} sub={`${cur.filename} · ${cur.mime_type} · sha256 ${String(cur.sha256).slice(0, 12)}…`} action={<a href={`/api/files/${cur.id}`} className="text-xs text-accent">Download</a>} />
        {previewable && cur.mime_type === "application/pdf" && <iframe src={`/api/files/${cur.id}?inline=1`} className="h-96 w-full border-b border-line" title="Preview" />}
        {previewable && cur.mime_type.startsWith("image/") && <img src={`/api/files/${cur.id}?inline=1`} alt={d.title} className="max-h-96 w-full border-b border-line object-contain" />}
        <div className="space-y-4 p-4">
          <ActionForm action={documentAction} hidden={{ documentId: id, op: "meta" }} className="grid gap-2">
            <Field label="Title"><Input name="title" defaultValue={d.title} /></Field>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Category"><Select name="category" defaultValue={d.category}>{CATEGORIES.map((c) => <option key={c} value={c}>{label(c)}</option>)}</Select></Field>
              <Field label="Tags (comma-separated)"><Input name="tags" defaultValue={(d.tags ?? []).join(", ")} /></Field>
            </div>
            <Submit variant="secondary">Save details</Submit>
          </ActionForm>
          <div className="flex flex-wrap gap-2">
            {!d.is_default_resume && <ActionButton action={documentAction} hidden={{ documentId: id, op: "default_resume" }} variant="secondary">Set as default résumé</ActionButton>}
            {!d.is_default_cv && <ActionButton action={documentAction} hidden={{ documentId: id, op: "default_cv" }} variant="secondary">Set as default CV</ActionButton>}
            {text?.text && <ActionButton action={documentAction} hidden={{ documentId: id, op: "import_profile" }} variant="secondary" title="Extract facts for review in your profile">Import into profile</ActionButton>}
            <ActionButton action={documentAction} hidden={{ documentId: id, op: "delete" }} variant="danger" confirm="Delete this file and all its versions?">Delete</ActionButton>
          </div>
          <div>
            <div className="mb-1 text-xs font-medium">Upload a new version</div>
            <Uploader replace={id} label="Replace with new version" compact />
            <p className="mt-1 text-[11px] text-muted">Existing drafts keep the exact version they were created with.</p>
          </div>
        </div>
      </Card>
      <Card>
        <CardHeader title="Used by projects" />
        <ul className="space-y-1 p-4 text-xs">{projects.length ? projects.map((p) => <li key={p.id}><Link href={`/projects/${p.id}?tab=files`} className="hover:text-accent">{p.title}</Link> — {label(p.usage)}</li>) : <li className="text-muted">Not assigned to any project.</li>}</ul>
      </Card>
      <Card>
        <CardHeader title="Versions" />
        <ul className="divide-y divide-line text-xs">{versions.map((v) => <li key={v.id} className="flex justify-between px-4 py-2"><span>v{v.version} · {v.filename} · {bytes(Number(v.size_bytes))}</span><a href={`/api/files/${v.id}`} className="text-accent">Download</a></li>)}</ul>
      </Card>
      {text?.text && (
        <Card>
          <CardHeader title="Extracted text" sub="What an agent sees when this file is used as context" />
          <pre className="max-h-80 overflow-auto p-4 font-sans text-xs whitespace-pre-wrap text-muted">{String(text.text).slice(0, 20000)}</pre>
        </Card>
      )}
    </div>
  );
}
