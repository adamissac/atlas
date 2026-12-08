import Link from "next/link";
import { CheckCircle2 } from "lucide-react";
import { db, listDrafts } from "@atlas/core";
import { DraftReview } from "@/components/draft-review";
import { ReviewKeys } from "@/components/review-keys";
import { Shown } from "@/components/selection";
import { Badge, Card, cn, Empty, PageHeader, SectionTabs, Segments, Split } from "@/components/ui";
import { ago, date } from "@/lib/format";
import { requireSession } from "@/lib/session";

export const metadata = { title: "Approvals" };

const VIEWS = {
  todo: { label: "Needs action", status: ["pending_approval", "approved", "failed", "uncertain"] },
  sent: { label: "Sent", status: ["queued", "sending", "sent"] },
  rejected: { label: "Rejected", status: ["rejected"] },
} as const;
const STATE: Record<string, [string, "warn" | "ok" | "err" | "neutral" | "accent"]> = {
  pending_approval: ["Review", "accent"], approved: ["Ready to send", "ok"], failed: ["Failed", "err"], uncertain: ["Checking", "warn"],
  queued: ["Sending", "neutral"], sending: ["Sending", "neutral"], sent: ["Sent", "ok"], rejected: ["Rejected", "neutral"],
};

export default async function Approvals({ searchParams }: { searchParams: Promise<{ draft?: string; view?: string; list?: string }> }) {
  const s = await requireSession();
  const sp = await searchParams;
  const view = (sp.view && sp.view in VIEWS ? sp.view : "todo") as keyof typeof VIEWS;
  const sql = db();
  const [drafts, followups] = await Promise.all([
    listDrafts(sql, s.workspaceId, { status: [...VIEWS[view].status] }),
    view === "sent"
      ? sql`select f.id, f.due_at, c.full_name, p.title as project_title from follow_up_tasks f left join contacts c on c.id = f.contact_id join projects p on p.id = f.project_id
          where f.workspace_id = ${s.workspaceId} and f.status = 'pending' order by f.due_at limit 50`
      : Promise.resolve([]),
  ]);
  // A steady order while reviewing (approving an email must not move it to the top of the list).
  drafts.sort((a, b) => +new Date(b.created_at) - +new Date(a.created_at) || String(a.id).localeCompare(String(b.id)));
  const selected = sp.draft && drafts.some((d) => d.id === sp.draft) ? sp.draft : drafts[0]?.id;
  const ids = drafts.map((d) => d.id);
  const at = selected ? ids.indexOf(selected) : -1;
  const href = (id?: string) => (id ? `/approvals?view=${view}&draft=${id}` : undefined);
  // After Send, Approve or Skip: the next email in the queue (or the one before, at the end of the list).
  const nav = at < 0 ? undefined : { index: at, total: ids.length, prev: href(ids[at - 1]), next: href(ids[at + 1]), after: href(ids[at + 1] ?? ids[at - 1]) ?? `/approvals?view=${view}` };
  return (
    <>
      <PageHeader title="Inbox" sub="Nothing sends until you approve it" />
      <SectionTabs section="inbox" active="/approvals" />
      <Segments items={(Object.keys(VIEWS) as (keyof typeof VIEWS)[]).map((k) => ({ href: `/approvals?view=${k}`, label: VIEWS[k].label, active: k === view }))} />
      {!drafts.length ? (
        <Card><Empty icon={<CheckCircle2 size={20} />} title={view === "todo" ? "You're all caught up" : "Nothing here"}>{view === "todo" ? "New emails from your projects show up here." : null}</Empty></Card>
      ) : (
        <Split
          byWidth
          picked={!sp.list}
          back={`/approvals?view=${view}&list=1`}
          list={
            <Card className="@4xl:sticky @4xl:top-4 @4xl:max-h-[85vh] @4xl:overflow-y-auto">
              <ul className="divide-y divide-line">
                {drafts.map((d) => {
                  const [txt, tone] = STATE[d.status] ?? [d.status, "neutral"];
                  return (
                    <li key={d.id}>
                      <Link href={`/approvals?view=${view}&draft=${d.id}`} aria-current={d.id === selected ? "true" : undefined} className={cn("block px-4 py-3 hover:bg-panel-2", d.id === selected && "@4xl:bg-panel-2")}>
                        <div className="flex items-center justify-between gap-2"><span className="truncate text-[13px] font-medium">{d.contact_name ?? d.to_email}</span><Badge tone={tone}>{txt}</Badge></div>
                        <div className="truncate text-xs text-muted">{d.project_title ?? "No project"} · {ago(d.updated_at)}</div>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </Card>
          }
          detail={selected && <><Shown draftId={selected} /><DraftReview workspaceId={s.workspaceId} draftId={selected} nav={nav} /></>}
        />
      )}
      {drafts.length > 0 && <ReviewKeys ids={drafts.map((d) => d.id)} selected={selected} base={`/approvals?view=${view}`} />}
      {followups.length > 0 && (
        <Card className="mt-4">
          <div className="border-b border-line px-4 py-2.5 text-[13px] font-medium">Follow-ups coming up</div>
          <ul className="divide-y divide-line text-xs">
            {followups.map((f) => <li key={f.id} className="flex justify-between gap-2 px-4 py-2"><span className="truncate">{f.full_name ?? "—"} <span className="text-muted">· {f.project_title}</span></span><span className="text-muted">drafted for your OK on {date(f.due_at)}</span></li>)}
          </ul>
        </Card>
      )}
    </>
  );
}
