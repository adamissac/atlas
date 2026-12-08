import { changeMark, db } from "@atlas/core";
import { apiSession } from "@/lib/session";

export const dynamic = "force-dynamic";

/** A fingerprint of when the signed-in workspace last changed. Pages poll this and re-read themselves only when it moves. */
export async function GET() {
  const s = await apiSession();
  if (!s) return Response.json({ error: "Unauthorized" }, { status: 401 });
  return Response.json({ mark: await changeMark(db(), s.workspaceId) }, { headers: { "Cache-Control": "no-store" } });
}
