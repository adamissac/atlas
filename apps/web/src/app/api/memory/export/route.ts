import { db, listMemory } from "@atlas/core";
import { apiSession } from "@/lib/session";

export const dynamic = "force-dynamic";

/** Everything Atlas remembers about the owner, as a file they can keep. */
export async function GET() {
  const s = await apiSession();
  if (!s) return Response.json({ error: "Sign in again." }, { status: 401 });
  const items = (await listMemory(db(), s.workspaceId)).map((m) => ({
    kind: m.kind, section: m.section, name: m.label, text: m.value, applies_to: m.project_title ?? "everything", private: m.is_private,
    in_use: m.enabled && m.status === "confirmed", source: m.provenance, saved: m.created_at, changed: m.updated_at,
  }));
  return new Response(JSON.stringify({ exported_at: new Date().toISOString(), items }, null, 2), {
    headers: { "Content-Type": "application/json", "Content-Disposition": 'attachment; filename="atlas-memory.json"', "Cache-Control": "private, no-store" },
  });
}
