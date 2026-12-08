import { db, storage } from "@atlas/core";
import { apiSession } from "@/lib/session";

/** A file a site sent during a task. Private to the task's workspace, and always handed over as a download: never shown or run in the browser. */
export async function GET(_: Request, { params }: { params: Promise<{ id: string; sha: string }> }) {
  const s = await apiSession();
  if (!s) return new Response("Unauthorized", { status: 401 });
  const { id, sha } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id) || !/^[0-9a-f]{64}$/.test(sha)) return new Response("Not found", { status: 404 });
  const [row] = await db()<{ storage_key: string; name: string }[]>`select storage_key, name from task_artifacts
    where task_id = ${id} and workspace_id = ${s.workspaceId} and kind = 'download' and sha256 = ${sha} limit 1`;
  if (!row) return new Response("Not found", { status: 404 });
  try {
    return new Response(new Uint8Array(await storage().get(row.storage_key)), { headers: {
      "Content-Type": "application/octet-stream", "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(row.name)}`,
      "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox" } });
  } catch { return new Response("Not found", { status: 404 }); }
}
