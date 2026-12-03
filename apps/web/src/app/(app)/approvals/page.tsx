import Link from "next/link";
import { CheckCircle2 } from "lucide-react";
import { db, listDrafts } from "@atlas/core";
import { DraftReview } from "@/components/draft-review";
import { Badge, Card, Empty, PageHeader } from "@/components/ui";
import { ago, label, statusTone } from "@/lib/format";
import { requireSession } from "@/lib/session";

export const metadata = { title: "Approval queue" };

export default async function Approvals({ searchParams }: { searchParams: Promise<{ draft?: string; view?: string }> }) {
  const s = await requireSession();
  const sp = await searchParams;
  const view = sp.view === "approved" ? "approved" : sp.view === "rejected" ? "rejected" : "pending";
  const status = view === "pending" ? ["pending_approval"] : view === "approved" ? ["approved", "queued", "sending", "uncertain", "failed"] : ["rejected"];
  const drafts = await listDrafts(db(), s.workspaceId, { status });
  const selected = sp.draft ?? drafts[0]?.id;
  return (
    <>
      <PageHeader crumb="Operations / Approval queue" title="Approval queue" sub="Nothing is sent without your explicit approval of the exact version." />
      <div className="mb-4 flex gap-1 text-[13px]">
        {(["pending", "approved", "rejected"] as const).map((v) => (
          <Link key={v} href={`/approvals?view=${v}`} className={`rounded-md px-3 py-1.5 ${v === view ? "bg-accent-soft font-medium" : "text-muted hover:text-fg"}`}>{v === "pending" ? "Awaiting approval" : v === "approved" ? "Approved / sending" : "Rejected"}</Link>
        ))}
      </div>
      {!drafts.length ? (
        <Card><Empty icon={<CheckCircle2 size={22} />} title={view === "pending" ? "Nothing awaiting approval" : "Nothing here"}>{view === "pending" ? "Drafts prepared by your agents will appear here for review." : ""}</Empty></Card>
      ) : (
        <div className="grid gap-4 xl:grid-cols-[340px_1fr]">
          <Card className="max-h-[82vh] overflow-y-auto">
            <ul className="divide-y divide-line">
              {drafts.map((d) => (
                <li key={d.id}>
                  <Link href={`/approvals?view=${view}&draft=${d.id}`} className={`block px-3 py-2.5 hover:bg-panel-2/60 ${d.id === selected ? "bg-accent-soft" : ""}`}>
                    <div className="flex items-center justify-between gap-2"><span className="truncate text-[13px] font-medium">{d.contact_name ?? d.to_email}</span><Badge tone={statusTone(d.status)}>{label(d.status)}</Badge></div>
                    <div className="truncate text-xs text-muted">{d.subject}</div>
                    <div className="mt-0.5 flex flex-wrap gap-x-2 text-[11px] text-muted"><span>{d.project_title}</span><span>{label(d.kind)}</span><span>{d.attachment_count} attachment(s)</span><span>{ago(d.updated_at)}</span>{d.validation?.passed === false && <span className="text-err">validation issues</span>}</div>
                  </Link>
                </li>
              ))}
            </ul>
          </Card>
          {selected && <DraftReview workspaceId={s.workspaceId} draftId={selected} />}
        </div>
      )}
    </>
  );
}
