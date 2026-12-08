import { db, storage } from "@atlas/core";
import { apiSession } from "@/lib/session";

/** A task's screenshot at one step. Private: only the signed-in owner of the task's workspace can load it. */
export async function GET(_: Request, { params }: { params: Promise<{ id: string; seq: string }> }) {
  const s = await apiSession();
  if (!s) return new Response("Unauthorized", { status: 401 });
  const { id, seq } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id) || !/^\d{1,4}$/.test(seq)) return new Response("Not found", { status: 404 });
  const [row] = await db()<{ screenshot_key: string | null }[]>`select screenshot_key from task_steps where task_id = ${id} and workspace_id = ${s.workspaceId} and seq = ${Number(seq)}`;
  if (!row?.screenshot_key) return new Response("Not found", { status: 404 });
  try {
    return new Response(new Uint8Array(await storage().get(row.screenshot_key)), { headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=3600", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox" } });
  } catch { return new Response("Not found", { status: 404 }); }
}
