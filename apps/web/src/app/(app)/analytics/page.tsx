import * as core from "@atlas/core";
import { Submit } from "@/components/action-form";
import { Card, CardHeader, Empty, PageHeader, Select, Table, td, th } from "@/components/ui";
import { date, label, usd } from "@/lib/format";
import { requireSession } from "@/lib/session";

export const metadata = { title: "Analytics" };

/** Single-series horizontal magnitude bar; the number is always shown as text beside it. */
function Bar({ value, max, title }: { value: number; max: number; title: string }) {
  return (
    <div className="flex items-center gap-2" title={title}>
      <div className="h-2 w-32 rounded-sm bg-panel-2"><div className="h-2 rounded-r-[4px] bg-accent" style={{ width: `${max ? Math.max(2, (value / max) * 100) : 0}%` }} /></div>
      <span className="tabular-nums">{value}</span>
    </div>
  );
}
const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : "—");

export default async function Analytics({ searchParams }: { searchParams: Promise<{ days?: string; project?: string }> }) {
  const s = await requireSession();
  const sp = await searchParams;
  const days = [7, 30, 90, 365].includes(Number(sp.days)) ? Number(sp.days) : 30;
  const to = new Date();
  const from = new Date(Date.now() - days * 86400_000);
  const sql = core.db();
  const [projects, a] = await Promise.all([core.listProjects(sql, s.workspaceId, { includeArchived: true }), core.analytics(sql, s.workspaceId, { from, to, projectId: sp.project || undefined })]);
  const totals = a.byProject.reduce((t, p) => ({ sent: t.sent + p.sent, replied: t.replied + p.replied, positive: t.positive + p.positive, qualified: t.qualified + p.qualified, drafts: t.drafts + p.drafts, cost: t.cost + p.cost }), { sent: 0, replied: 0, positive: 0, qualified: 0, drafts: 0, cost: 0 });
  const maxDaily = Math.max(0, ...a.daily.map((d) => Math.max(d.discovered, d.drafts, d.sent, d.replies)));
  const maxOrg = Math.max(0, ...a.byOrg.map((o) => o.n));
  const maxClass = Math.max(0, ...a.classes.map((c) => c.n));
  return (
    <>
      <PageHeader crumb="Operations / Analytics" title="Analytics" sub="Computed from recorded events, messages and usage — nothing is estimated or invented." />
      <form className="mb-4 flex gap-2" action="/analytics">
        <Select name="days" defaultValue={String(days)} className="w-40">{[7, 30, 90, 365].map((d) => <option key={d} value={d}>Last {d} days</option>)}</Select>
        <Select name="project" defaultValue={sp.project ?? ""} className="w-56"><option value="">All projects</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}</Select>
        <Submit variant="secondary">Apply</Submit>
      </form>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-6">
        {[["Qualified contacts", totals.qualified], ["Drafts", totals.drafts], ["Emails sent", totals.sent], ["Reply rate", pct(totals.replied, totals.sent)], ["Positive reply rate", pct(totals.positive, totals.sent)], ["API spend (est.)", usd(totals.cost)]].map(([l, v]) => (
          <Card key={String(l)} className="px-4 py-3"><div className="text-xs text-muted">{l}</div><div className="mt-1 text-xl font-semibold tabular-nums">{v}</div></Card>
        ))}
      </div>
      <Card className="mt-4">
        <CardHeader title="By project" />
        {!a.byProject.length ? <Empty title="No projects" /> : (
          <Table>
            <thead><tr>{["Project", "Qualified", "Drafts", "Approvals", "Sent", "Replied", "Reply rate", "Positive", "API spend"].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
            <tbody>{a.byProject.map((p) => <tr key={p.id} className="tabular-nums"><td className={`${td} font-sans`}>{p.title}</td><td className={td}>{p.qualified}</td><td className={td}>{p.drafts}</td><td className={td}>{p.approvals}</td><td className={td}>{p.sent}</td><td className={td}>{p.replied}</td><td className={td}>{pct(p.replied, p.sent)}</td><td className={td}>{p.positive}</td><td className={td}>{usd(p.cost)}</td></tr>)}</tbody>
          </Table>
        )}
      </Card>
      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader title="Daily activity" sub="Counts of recorded events per day" />
          {!a.daily.length ? <Empty title="No activity in this period" /> : (
            <Table className="text-xs">
              <thead><tr>{["Day", "Contacts found", "Drafts", "Sent", "Replies"].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
              <tbody>{a.daily.map((d) => <tr key={String(d.day)}><td className={td}>{date(d.day)}</td>{(["discovered", "drafts", "sent", "replies"] as const).map((k) => <td key={k} className={td}><Bar value={d[k]} max={maxDaily} title={`${label(k)} on ${date(d.day)}: ${d[k]}`} /></td>)}</tr>)}</tbody>
            </Table>
          )}
        </Card>
        <Card>
          <CardHeader title="Reply classifications" />
          {!a.classes.length ? <Empty title="No replies in this period" /> : (
            <Table className="text-xs"><tbody>{a.classes.map((c) => <tr key={c.classification ?? "none"}><td className={td}>{core.CLASSIFICATION_LABEL[c.classification as core.Classification] ?? "Unclassified"}</td><td className={td}><Bar value={c.n} max={maxClass} title={`${c.n} replies`} /></td></tr>)}</tbody></Table>
          )}
        </Card>
        <Card>
          <CardHeader title="Qualified contacts by organization" />
          {!a.byOrg.length ? <Empty title="No qualified contacts in this period" /> : (
            <Table className="text-xs"><tbody>{a.byOrg.map((o) => <tr key={o.name}><td className={td}>{o.name}</td><td className={td}><Bar value={o.n} max={maxOrg} title={`${o.n} qualified at ${o.name}`} /></td></tr>)}</tbody></Table>
          )}
        </Card>
        <Card>
          <CardHeader title="Source verification" sub="Research claims by verification status" />
          {!a.sources.length ? <Empty title="No research in this period" /> : (
            <Table className="text-xs"><tbody>{a.sources.map((x) => <tr key={x.verification_status}><td className={td}>{label(x.verification_status)}</td><td className={`${td} tabular-nums`}>{x.n}</td></tr>)}</tbody></Table>
          )}
        </Card>
      </div>
    </>
  );
}
