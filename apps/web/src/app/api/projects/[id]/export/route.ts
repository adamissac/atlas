import { db, getProject, toCsv, toXlsx, trackerRows } from "@atlas/core";
import { apiSession } from "@/lib/session";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const s = await apiSession();
  if (!s) return new Response("Unauthorized", { status: 401 });
  const { id } = await params;
  const p = await getProject(db(), s.workspaceId, id).catch(() => null);
  if (!p) return new Response("Not found", { status: 404 });
  const rows = await trackerRows(db(), s.workspaceId, id);
  const fmt = new URL(req.url).searchParams.get("format") === "xlsx" ? "xlsx" : "csv";
  const name = `${p.title.replace(/[^\w\- ]+/g, "").trim() || "tracker"}-${new Date().toISOString().slice(0, 10)}`;
  if (fmt === "xlsx") {
    return new Response(new Uint8Array(await toXlsx(rows, p.title)), { headers: { "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Content-Disposition": `attachment; filename="${name}.xlsx"` } });
  }
  return new Response("﻿" + toCsv(rows), { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}.csv"` } });
}
