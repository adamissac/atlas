import { db, getDocumentVersionBytes } from "@atlas/core";
import { apiSession } from "@/lib/session";

/** Authenticated download/preview of a private document version (integrity-checked). */
export async function GET(req: Request, { params }: { params: Promise<{ versionId: string }> }) {
  const s = await apiSession();
  if (!s) return new Response("Unauthorized", { status: 401 });
  const { versionId } = await params;
  try {
    const f = await getDocumentVersionBytes(db(), s.workspaceId, versionId);
    const inline = new URL(req.url).searchParams.get("inline") === "1" && /^(application\/pdf|image\/|text\/plain)/.test(f.mime);
    return new Response(new Uint8Array(f.data), {
      headers: {
        "Content-Type": f.mime,
        "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${f.filename.replace(/"/g, "")}"`,
        "Cache-Control": "private, no-store",
        "Content-Security-Policy": "sandbox",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (e) {
    return new Response((e as Error).message, { status: 404 });
  }
}
