import Link from "next/link";
import * as core from "@atlas/core";
import { factAction, linksAction, updateProfileAction } from "@/app/actions";
import { ActionButton, ActionForm, Submit } from "@/components/action-form";
import { Uploader } from "@/components/uploader";
import { Badge, Card, CardHeader, Field, Input, PageHeader, SettingsTabs, Select, Textarea } from "@/components/ui";
import { label } from "@/lib/format";
import { requireSession } from "@/lib/session";

export const metadata = { title: "Profile" };

/** What the AI may say about the owner. In the order it matters: résumé, links, basics, then every single fact. */
export default async function Profile() {
  const s = await requireSession();
  const sql = core.db();
  const [{ profile, facts }, docs] = await Promise.all([core.getProfile(sql, s.workspaceId), core.listDocuments(sql, s.workspaceId)]);
  const p = profile as { full_name?: string; headline?: string; signature?: string; writing_preferences?: string };
  const resume = docs.find((d) => d.is_default_resume);
  const pending = facts.filter((f) => f.status === "pending_review");
  const confirmed = facts.filter((f) => f.status === "confirmed");
  const link = (name: string) => confirmed.find((f) => f.section === "links" && f.label === name)?.value ?? "";
  const named: readonly string[] = core.PROFILE_LINKS;
  const bySection = core.PROFILE_SECTIONS.map((sec) => [sec, confirmed.filter((f) => f.section === sec && !(sec === "links" && named.includes(f.label)))] as const).filter(([, fs]) => fs.length);
  return (
    <>
      <PageHeader title="Settings" />
      <SettingsTabs active="/profile" />
      <div className="mx-auto max-w-3xl space-y-4">
        <p className="text-[13px] text-muted">Emails are written from what is on this page. The more that is here and checked, the more an email sounds like you. Anything marked private is never sent to the AI.</p>

        <Card>
          <CardHeader title="Résumé" sub="The AI reads it for every project, so emails can mention your real work" />
          <div className="space-y-3 p-4">
            {resume
              ? <p className="text-[13px]"><Link href={`/files?doc=${resume.id}`} className="font-medium hover:text-accent">{resume.title}</Link> <span className="text-muted">· main résumé</span></p>
              : <p className="text-[13px] text-warn">No résumé yet, so emails can only use the facts below</p>}
            <Uploader category="resume" replace={resume?.id} compact label={resume ? "Upload a newer version" : "Upload your résumé (PDF or Word)"} />
          </div>
        </Card>

        {pending.length > 0 && (
          <Card>
            <CardHeader title={`${pending.length} ${pending.length === 1 ? "fact" : "facts"} from your résumé to check`} sub="The AI uses a fact only after you confirm it. Open one to fix or delete it"
              action={<ActionButton action={factAction} hidden={{ op: "confirm_all" }} variant="primary">Confirm all</ActionButton>} />
            <ul className="divide-y divide-line">{pending.map((f) => <FactRow key={f.id} f={f} />)}</ul>
          </Card>
        )}

        <Card>
          <CardHeader title="Links" sub="An email may include up to two of these when they back up what it says" />
          <ActionForm action={linksAction} className="space-y-3 p-4">
            <div className="grid gap-3 sm:grid-cols-2">
              {core.PROFILE_LINKS.map((n) => <Field key={n} label={n}><Input name={n} inputMode="url" autoCapitalize="none" defaultValue={link(n)} placeholder={n === "GitHub" ? "https://github.com/you" : n === "LinkedIn" ? "https://linkedin.com/in/you" : "https://"} /></Field>)}
            </div>
            <Submit>Save links</Submit>
          </ActionForm>
        </Card>

        <Card>
          <CardHeader title="Basics" />
          <ActionForm action={updateProfileAction} className="space-y-3 p-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Full name"><Input name="full_name" defaultValue={p.full_name ?? ""} /></Field>
              <Field label="Headline"><Input name="headline" defaultValue={p.headline ?? ""} placeholder="e.g. Computer science undergraduate" /></Field>
            </div>
            <Field label="Email signature"><Textarea name="signature" rows={3} defaultValue={p.signature ?? ""} /></Field>
            <Field label="How you write" hint="Applied to every email"><Textarea name="writing_preferences" rows={2} defaultValue={p.writing_preferences ?? ""} placeholder="e.g. short sentences, no exclamation marks" /></Field>
            <Submit>Save</Submit>
          </ActionForm>
        </Card>

        {bySection.map(([sec, fs]) => (
          <Card key={sec}>
            <CardHeader title={label(sec)} />
            <ul className="divide-y divide-line">{fs.map((f) => <FactRow key={f.id} f={f} />)}</ul>
          </Card>
        ))}

        <Card>
          <CardHeader title="Add a fact" sub="Something true about you that the résumé doesn't say" />
          <ActionForm action={factAction} hidden={{ op: "add" }} resetOnSuccess className="space-y-3 p-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Kind"><Select name="section" defaultValue="projects">{core.PROFILE_SECTIONS.map((x) => <option key={x} value={x}>{label(x)}</option>)}</Select></Field>
              <Field label="Name"><Input name="label" placeholder="e.g. Robot arm project" required /></Field>
            </div>
            <Field label="Details"><Textarea name="value" rows={2} required placeholder="e.g. Built a 3-joint arm and wrote its controller in Python" /></Field>
            <label className="flex items-center gap-2 text-[13px]"><input type="checkbox" name="is_private" /> Private: never sent to the AI</label>
            <Submit>Add</Submit>
          </ActionForm>
        </Card>
      </div>
    </>
  );
}

function FactRow({ f }: { f: { id: string; label: string; value: string; is_private: boolean; status: string; provenance: string } }) {
  return (
    <li className="px-4 py-3 text-[13px]">
      <details>
        <summary className="flex cursor-pointer list-none flex-wrap items-start gap-x-3 gap-y-1">
          <span className="w-full font-medium sm:w-40 sm:shrink-0">{f.label}</span>
          {f.value !== f.label && <span className="min-w-0 flex-1 whitespace-pre-wrap text-muted">{f.value}</span>}
          {f.is_private && <Badge tone="warn">Private</Badge>}
        </summary>
        <div className="mt-3 space-y-2">
          <ActionForm action={factAction} hidden={{ op: "edit", factId: f.id }} className="space-y-2">
            <Input name="label" defaultValue={f.label} />
            <Textarea name="value" rows={2} defaultValue={f.value} />
            <Submit variant="secondary">Save</Submit>
          </ActionForm>
          <div className="flex flex-wrap gap-2">
            {f.status === "pending_review" && <ActionButton action={factAction} hidden={{ op: "confirm", factId: f.id }} variant="primary">Confirm</ActionButton>}
            <ActionButton action={factAction} hidden={{ op: "toggle_private", factId: f.id }} variant="ghost">{f.is_private ? "Let the AI use it" : "Make private"}</ActionButton>
            <ActionButton action={factAction} hidden={{ op: "delete", factId: f.id }} variant="ghost">Delete</ActionButton>
          </div>
        </div>
      </details>
    </li>
  );
}
