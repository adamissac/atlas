import { db, workerStatus } from "@atlas/core";

/** Unauthenticated liveness check: reports only up/down, no data. */
export async function GET() {
  try {
    await db()`select 1`;
    const w = await workerStatus(db(), null);
    return Response.json({ ok: true, database: "up", worker: w.online ? "online" : "offline" });
  } catch {
    return Response.json({ ok: false, database: "down" }, { status: 503 });
  }
}
