import { db, schemaStatus, workerMatches, workerStatus } from "@atlas/core";

export const dynamic = "force-dynamic";

/**
 * Unauthenticated check: up/down, whether the database fits this code, and whether the Mac worker runs the same version.
 * No data, no names, no addresses.
 */
export async function GET() {
  const code = (process.env.VERCEL_GIT_COMMIT_SHA ?? "").slice(0, 7) || "local";
  try {
    await db()`select 1`;
    const s = await schemaStatus(db());
    const w = await workerStatus(db());
    const mac = w.workers.find((r) => r.online && r.mode !== "cloud");
    const body = {
      ok: s.ok,
      code,
      database: "up",
      schema: s.ok ? "current" : "behind",
      schema_needed: s.head,
      schema_applied: s.dbHead,
      missing: s.missing.length,
      worker: w.online ? "online" : "offline",
      mac_worker: mac ? (workerMatches(mac.version) ? "current" : "outdated") : "offline",
    };
    return Response.json(body, { status: s.ok ? 200 : 503 });
  } catch {
    return Response.json({ ok: false, code, database: "down" }, { status: 503 });
  }
}
