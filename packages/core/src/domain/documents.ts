import { randomUUID } from "node:crypto";
import type { Db, Sql } from "../db/client";
import { sha256 } from "../security/crypto";
import { storage } from "../storage";
import { audit } from "./events";
import { importResumeFacts } from "./profile";

export const ALLOWED_MIME: Record<string, string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  txt: "text/plain",
  md: "text/markdown",
  csv: "text/csv",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
};
export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

export type DocumentUsage = "context" | "required_attachment" | "optional_attachment" | "internal";

/** Detect MIME by extension AND magic bytes; reject mismatches (e.g. an .exe renamed to .pdf). */
export function detectMime(filename: string, data: Buffer): string {
  const ext = filename.toLowerCase().split(".").pop() ?? "";
  const mime = ALLOWED_MIME[ext];
  if (!mime) throw new Error(`Unsupported file type: .${ext}`);
  const head = data.subarray(0, 8);
  const isPdf = head.subarray(0, 5).toString("latin1") === "%PDF-";
  const isZip = head[0] === 0x50 && head[1] === 0x4b;
  const isPng = head[0] === 0x89 && head.subarray(1, 4).toString("latin1") === "PNG";
  const isJpg = head[0] === 0xff && head[1] === 0xd8;
  const ok =
    (ext === "pdf" && isPdf) ||
    ((ext === "docx" || ext === "xlsx") && isZip) ||
    (ext === "png" && isPng) ||
    ((ext === "jpg" || ext === "jpeg") && isJpg) ||
    (ext === "webp" && head.subarray(0, 4).toString("latin1") === "RIFF") ||
    (["txt", "md", "csv"].includes(ext) && !data.subarray(0, 4096).includes(0));
  if (!ok) throw new Error(`File content does not match its .${ext} extension.`);
  return mime;
}

export async function extractText(mime: string, data: Buffer): Promise<{ status: "ok" | "unsupported" | "failed"; text?: string; error?: string }> {
  try {
    if (mime === "application/pdf") {
      const { extractText: pdfText, getDocumentProxy } = await import("unpdf");
      const pdf = await getDocumentProxy(new Uint8Array(data));
      const { text } = await pdfText(pdf, { mergePages: true });
      return { status: "ok", text: String(text).trim() };
    }
    if (mime.includes("wordprocessingml")) {
      const mammoth = await import("mammoth");
      const r = await mammoth.extractRawText({ buffer: data });
      return { status: "ok", text: r.value.trim() };
    }
    if (mime.startsWith("text/")) return { status: "ok", text: data.toString("utf8") };
    return { status: "unsupported" };
  } catch (e) {
    return { status: "failed", error: (e as Error).message };
  }
}

export async function uploadDocument(
  sql: Sql,
  input: { workspaceId: string; userId?: string; filename: string; data: Buffer; title?: string; category?: string; tags?: string[]; replaceDocumentId?: string },
) {
  if (input.data.length === 0) throw new Error("File is empty.");
  if (input.data.length > MAX_UPLOAD_BYTES) throw new Error("File exceeds 20 MB limit.");
  const filename = input.filename.replace(/[/\\]/g, "_").slice(0, 200);
  const mime = detectMime(filename, input.data);
  const hash = sha256(input.data);
  const key = `${input.workspaceId}/${randomUUID()}/${hash.slice(0, 16)}`;
  await storage().put(key, input.data, mime);
  const extraction = await extractText(mime, input.data);

  return sql.begin(async (tx) => {
    let documentId = input.replaceDocumentId;
    let version = 1;
    if (documentId) {
      const [d] = await tx`update documents set current_version = current_version + 1, updated_at = now()
        where id = ${documentId} and workspace_id = ${input.workspaceId} returning current_version`;
      if (!d) throw new Error("Document not found");
      version = d.current_version;
    } else {
      const [d] = await tx`insert into documents (workspace_id, title, category, tags)
        values (${input.workspaceId}, ${input.title || filename}, ${input.category || guessCategory(filename)}, ${input.tags ?? []})
        returning id`;
      documentId = d.id;
    }
    const [v] = await tx`insert into document_versions (document_id, version, filename, mime_type, size_bytes, sha256, storage_key)
      values (${documentId!}, ${version}, ${filename}, ${mime}, ${input.data.length}, ${hash}, ${key}) returning id`;
    await tx`insert into document_extractions (document_version_id, status, text, error)
      values (${v.id}, ${extraction.status}, ${extraction.text ?? null}, ${extraction.error ?? null})`;
    await audit(tx, { workspaceId: input.workspaceId, userId: input.userId, action: version > 1 ? "document.replaced" : "document.uploaded", entity: "document", entityId: documentId, metadata: { filename, sha256: hash } });
    // A project where the user asked for their résumé to be attached, before there was one: this file is it.
    const [cat] = await tx`select category from documents where id = ${documentId!}`;
    if (["resume", "cv"].includes(cat.category)) {
      const waiting = await tx`select id from projects where workspace_id = ${input.workspaceId} and understanding ? 'attach' and understanding->'attach'->>'documentId' is null and status <> 'archived'`;
      for (const w of waiting) {
        await tx`insert into project_documents (project_id, document_id, usage) values (${w.id}, ${documentId!}, 'required_attachment') on conflict (project_id, document_id) do update set usage = 'required_attachment'`;
        await tx`update projects set understanding = jsonb_set(understanding, '{attach}', ${tx.json({ documentId: documentId!, filename })}) where id = ${w.id}`;
      }
    }
    return { documentId: documentId!, versionId: v.id as string, version, mime, sha256: hash, extraction: extraction.status };
  });
}

function guessCategory(filename: string) {
  const f = filename.toLowerCase();
  if (/resume|résumé/.test(f)) return "resume";
  if (/\bcv\b|curriculum/.test(f)) return "cv";
  if (/transcript/.test(f)) return "transcript";
  if (/cover/.test(f)) return "cover_letter";
  if (/portfolio/.test(f)) return "portfolio";
  if (/deck|pitch/.test(f)) return "pitch_deck";
  return "other";
}

export async function listDocuments(sql: Db, workspaceId: string) {
  return sql`
    select d.*, v.id as version_id, v.filename, v.mime_type, v.size_bytes, v.sha256, v.created_at as version_created_at,
      x.status as extraction_status, length(coalesce(x.text,'')) as extracted_chars,
      (select count(*)::int from project_documents pd where pd.document_id = d.id) as project_count
    from documents d
    join document_versions v on v.document_id = d.id and v.version = d.current_version
    left join document_extractions x on x.document_version_id = v.id
    where d.workspace_id = ${workspaceId}
    order by d.updated_at desc`;
}

export async function getDocumentVersionBytes(sql: Db, workspaceId: string, versionId: string) {
  const [v] = await sql`select v.* from document_versions v join documents d on d.id = v.document_id
    where v.id = ${versionId} and d.workspace_id = ${workspaceId}`;
  if (!v) throw new Error("Document not found");
  const data = await storage().get(v.storage_key);
  if (sha256(data) !== v.sha256) throw new Error(`Integrity check failed for ${v.filename}`);
  return { data, filename: v.filename as string, mime: v.mime_type as string, sha256: v.sha256 as string };
}

export async function setProjectDocuments(sql: Db, workspaceId: string, projectId: string, docs: { documentId: string; usage: DocumentUsage }[]) {
  const [p] = await sql`select id from projects where id = ${projectId} and workspace_id = ${workspaceId}`;
  if (!p) throw new Error("Project not found");
  await sql`delete from project_documents where project_id = ${projectId}`;
  for (const d of docs) {
    await sql`insert into project_documents (project_id, document_id, usage)
      select ${projectId}, id, ${d.usage} from documents where id = ${d.documentId} and workspace_id = ${workspaceId}`;
  }
}

/**
 * The only way agents obtain document content: documents explicitly assigned to the project, plus the main résumé.
 * A private file (documents.private) is never read by AI: if it is attached, the agent learns only its name.
 * A file marked 'internal' in this project is left out entirely.
 */
export async function getAgentDocumentContext(sql: Db, projectId: string) {
  return sql<{ document_id: string; title: string; usage: DocumentUsage; filename: string; text: string | null; version_id: string; sha256: string; mime_type: string; private: boolean }[]>`
    select d.id as document_id, d.title, pd.usage, v.filename, case when d.private then null else x.text end as text, v.id as version_id, v.sha256, v.mime_type, d.private
    from project_documents pd
    join documents d on d.id = pd.document_id
    join document_versions v on v.document_id = d.id and v.version = d.current_version
    left join document_extractions x on x.document_version_id = v.id
    where pd.project_id = ${projectId} and pd.usage <> 'internal'
    union all
    select d.id, d.title, 'context', v.filename, x.text, v.id, v.sha256, v.mime_type, d.private
    from projects p
    join documents d on d.workspace_id = p.workspace_id and d.is_default_resume and not d.private
    join document_versions v on v.document_id = d.id and v.version = d.current_version
    left join document_extractions x on x.document_version_id = v.id
    where p.id = ${projectId} and not exists (select 1 from project_documents pd where pd.project_id = p.id and pd.document_id = d.id)
    order by title`;
}

/** A file uploaded as the résumé: becomes the main résumé if there is none, and its facts go to the profile for review. */
export async function setAsResume(sql: Db, workspaceId: string, documentId: string) {
  if (await isPrivate(sql, workspaceId, documentId)) return 0;
  await sql`update documents set is_default_resume = true, category = 'resume' where id = ${documentId} and workspace_id = ${workspaceId}
    and not exists (select 1 from documents where workspace_id = ${workspaceId} and is_default_resume)`;
  const [x] = await sql`select x.text from documents d join document_versions v on v.document_id = d.id and v.version = d.current_version
    join document_extractions x on x.document_version_id = v.id where d.id = ${documentId} and d.workspace_id = ${workspaceId}`;
  return x?.text ? importResumeFacts(sql, workspaceId, documentId, x.text) : 0;
}

export async function getRequiredAttachments(sql: Db, projectId: string) {
  return sql<{ document_id: string; version_id: string; filename: string; mime_type: string; sha256: string; storage_key: string }[]>`
    select d.id as document_id, v.id as version_id, v.filename, v.mime_type, v.sha256, v.storage_key
    from project_documents pd
    join documents d on d.id = pd.document_id
    join document_versions v on v.document_id = d.id and v.version = d.current_version
    where pd.project_id = ${projectId} and pd.usage = 'required_attachment'`;
}

/** Verify each attachment exists in storage with the recorded bytes. Returns problems (empty = OK). */
export async function verifyAttachments(sql: Db, attachments: { version_id?: string; document_version_id?: string }[]) {
  const problems: string[] = [];
  for (const a of attachments) {
    const id = a.version_id ?? a.document_version_id;
    const [v] = await sql`select * from document_versions where id = ${id!}`;
    if (!v) { problems.push(`Attachment version ${id} no longer exists`); continue; }
    try {
      const data = await storage().get(v.storage_key);
      if (sha256(data) !== v.sha256) problems.push(`${v.filename}: checksum mismatch`);
      else if (!data.length) problems.push(`${v.filename}: empty file`);
    } catch {
      problems.push(`${v.filename}: missing from storage`);
    }
  }
  return problems;
}

async function isPrivate(sql: Db, workspaceId: string, documentId: string) {
  const [d] = await sql`select private from documents where id = ${documentId} and workspace_id = ${workspaceId}`;
  return d?.private === true;
}

/** Pull résumé facts from a file into Memory for review. Refused for a private file: its text never leaves it. */
export async function importDocumentFacts(sql: Db, workspaceId: string, documentId: string) {
  if (await isPrivate(sql, workspaceId, documentId)) throw new Error("This file is private, so Atlas doesn't read it. Turn private off first.");
  const [x] = await sql`select x.text from documents d join document_versions v on v.document_id = d.id and v.version = d.current_version
    join document_extractions x on x.document_version_id = v.id where d.id = ${documentId} and d.workspace_id = ${workspaceId}`;
  if (!x?.text) throw new Error("Atlas couldn't read any text in this file.");
  return importResumeFacts(sql, workspaceId, documentId, x.text);
}

/**
 * Private on: AI stops reading the file everywhere. Facts taken from it that are still waiting for review are dropped;
 * ones already confirmed become private facts (kept, shown in Memory, never given to AI) until the owner says otherwise.
 * Private off: the file can be read again; facts stay as they are.
 */
export async function setDocumentPrivate(sql: Sql, workspaceId: string, documentId: string, on: boolean) {
  return sql.begin(async (tx) => {
    const [d] = await tx`update documents set private = ${on}, updated_at = now() where id = ${documentId} and workspace_id = ${workspaceId} returning id`;
    if (!d) throw new Error("File not found");
    if (!on) return { dropped: 0, hidden: 0 };
    const dropped = await tx`delete from profile_facts where workspace_id = ${workspaceId} and provenance = ${"resume:" + documentId} and status = 'pending_review' returning id`;
    const hidden = await tx`update profile_facts set is_private = true, updated_at = now() where workspace_id = ${workspaceId} and provenance = ${"resume:" + documentId} and not is_private returning id`;
    return { dropped: dropped.length, hidden: hidden.length };
  });
}
