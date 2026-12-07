import { db, getProject, projectReport, RESULT_COLUMNS, resultRows, toCsv, toXlsx, TRACKER_COLUMNS, trackerRows } from "@atlas/core";
import { apiSession } from "@/lib/session";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const s = await apiSession();
  if (!s) return new Response("Unauthorized", { status: 401 });
  const { id } = await params;
  const p = await getProject(db(), s.workspaceId, id).catch(() => null);
  if (!p) return new Response("Not found", { status: 404 });
  const outreach = p.workflow === "outreach";
  const rows = outreach ? await trackerRows(db(), s.workspaceId, id) : await resultRows(db(), s.workspaceId, id);
  const columns = outreach ? TRACKER_COLUMNS : RESULT_COLUMNS;
  const format = new URL(req.url).searchParams.get("format");
  const fmt = format === "xlsx" ? "xlsx" : format === "md" ? "md" : "csv";
  const name = `${p.title.replace(/[^\w\- ]+/g, "").trim() || "tracker"}-${new Date().toISOString().slice(0, 10)}`;
  if (fmt === "md") {
    return new Response(await projectReport(db(), s.workspaceId, id), { headers: { "Content-Type": "text/markdown; charset=utf-8", "Content-Disposition": `attachment; filename="${name}.md"` } });
  }
  if (fmt === "xlsx") {
    return new Response(new Uint8Array(await toXlsx(rows, p.title, columns)), { headers: { "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Content-Disposition": `attachment; filename="${name}.xlsx"` } });
  }
  return new Response("﻿" + toCsv(rows, columns), { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}.csv"` } });
}
