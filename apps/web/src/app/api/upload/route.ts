import { db, emitEvent, MAX_UPLOAD_BYTES, uploadDocument, setAsResume } from "@atlas/core";
import { apiSession } from "@/lib/session";

export const runtime = "nodejs";

/** Multipart upload into the private document library. Same-origin only. */
export async function POST(req: Request) {
  const s = await apiSession();
  if (!s) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const origin = req.headers.get("origin");
  if (origin && new URL(origin).host !== req.headers.get("host")) return Response.json({ error: "Cross-origin upload refused" }, { status: 403 });
  const len = Number(req.headers.get("content-length") ?? 0);
  if (len > MAX_UPLOAD_BYTES + 1_000_000) return Response.json({ error: "File exceeds 20 MB limit" }, { status: 413 });
  const fd = await req.formData();
  const files = fd.getAll("file").filter((f): f is File => f instanceof File);
  if (!files.length) return Response.json({ error: "No file provided" }, { status: 400 });
  const results = [];
  for (const f of files) {
    try {
      const r = await uploadDocument(db(), {
        workspaceId: s.workspaceId, userId: s.userId, filename: f.name, data: Buffer.from(await f.arrayBuffer()),
        title: String(fd.get("title") || "") || undefined, category: String(fd.get("category") || "") || undefined,
        replaceDocumentId: String(fd.get("replace") || "") || undefined,
      });
      await emitEvent(db(), { workspaceId: s.workspaceId, type: "document.uploaded", message: `Uploaded ${f.name}${r.version > 1 ? ` (version ${r.version})` : ""}` });
      const facts = fd.get("category") === "resume" ? await setAsResume(db(), s.workspaceId, r.documentId) : undefined;
      results.push({ name: f.name, ...r, facts });
    } catch (e) {
      results.push({ name: f.name, error: (e as Error).message });
    }
  }
  return Response.json({ results });
}
