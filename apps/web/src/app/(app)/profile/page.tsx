import Link from "next/link";
import * as core from "@atlas/core";
import { factAction, updateProfileAction } from "@/app/actions";
import { ActionButton, ActionForm, Submit } from "@/components/action-form";
import { Badge, Card, CardHeader, Field, Input, Notice, PageHeader, Select, Textarea } from "@/components/ui";
import { label } from "@/lib/format";
import { requireSession } from "@/lib/session";

export const metadata = { title: "User profile" };

export default async function Profile() {
  const s = await requireSession();
  const { profile, facts } = await core.getProfile(core.db(), s.workspaceId);
  const p = profile as { full_name?: string; headline?: string; signature?: string; writing_preferences?: string };
  const pending = facts.filter((f) => f.status === "pending_review");
  const confirmed = facts.filter((f) => f.status === "confirmed");
  const bySection = core.PROFILE_SECTIONS.map((sec) => [sec, confirmed.filter((f) => f.section === sec)] as const).filter(([, fs]) => fs.length);
  return (
    <>
      <PageHeader crumb="Configuration / User profile" title="User profile" sub="Reusable facts about you. Agents only see confirmed facts that are not marked private, and must not claim anything that isn’t here." />
      <div className="grid gap-4 xl:grid-cols-[420px_1fr]">
        <div className="space-y-4">
          <Card>
            <CardHeader title="Basics" />
            <ActionForm action={updateProfileAction} className="space-y-3 p-4">
              <Field label="Full name"><Input name="full_name" defaultValue={p.full_name ?? ""} /></Field>
              <Field label="Headline"><Input name="headline" defaultValue={p.headline ?? ""} placeholder="e.g. Computer science undergraduate" /></Field>
              <Field label="Default email signature"><Textarea name="signature" rows={4} defaultValue={p.signature ?? ""} /></Field>
              <Field label="Writing preferences" hint="Applied to every generated email."><Textarea name="writing_preferences" rows={3} defaultValue={p.writing_preferences ?? ""} placeholder="e.g. no exclamation marks, avoid “passionate”" /></Field>
              <Submit>Save</Submit>
            </ActionForm>
          </Card>
          <Card>
            <CardHeader title="Add a fact" />
            <ActionForm action={factAction} hidden={{ op: "add" }} resetOnSuccess className="space-y-3 p-4">
              <div className="grid grid-cols-2 gap-2">
                <Field label="Section"><Select name="section">{core.PROFILE_SECTIONS.map((x) => <option key={x} value={x}>{label(x)}</option>)}</Select></Field>
                <Field label="Label"><Input name="label" placeholder="e.g. GPA" required /></Field>
              </div>
              <Field label="Value"><Textarea name="value" rows={2} required /></Field>
              <label className="flex items-center gap-2 text-xs"><input type="checkbox" name="is_private" /> Private — never sent to AI providers</label>
              <Submit>Add</Submit>
            </ActionForm>
          </Card>
        </div>
        <div className="space-y-4">
          {pending.length > 0 && (
            <Card>
              <CardHeader title={`${pending.length} imported facts awaiting review`} sub="Extracted automatically from your résumé. Check each one; edit or delete anything wrong." action={<ActionButton action={factAction} hidden={{ op: "confirm_all" }} variant="primary">Confirm all</ActionButton>} />
              <ul className="divide-y divide-line">{pending.map((f) => <FactRow key={f.id} f={f} />)}</ul>
            </Card>
          )}
          {!facts.length && <Notice tone="accent">No facts yet. Upload your résumé in the <Link href="/files" className="underline">File Library</Link> and choose “Import into profile”, or add facts manually.</Notice>}
          {bySection.map(([sec, fs]) => (
            <Card key={sec}>
              <CardHeader title={label(sec)} />
              <ul className="divide-y divide-line">{fs.map((f) => <FactRow key={f.id} f={f} />)}</ul>
            </Card>
          ))}
        </div>
      </div>
    </>
  );
}

function FactRow({ f }: { f: { id: string; label: string; value: string; is_private: boolean; status: string; provenance: string } }) {
  return (
    <li className="px-4 py-2.5 text-xs">
      <details>
        <summary className="flex cursor-pointer list-none items-start gap-2">
          <span className="w-40 shrink-0 font-medium">{f.label}</span>
          <span className="flex-1 whitespace-pre-wrap text-muted">{f.value}</span>
          {f.is_private && <Badge tone="warn">private</Badge>}
          {f.provenance !== "manual" && <Badge>{f.provenance}</Badge>}
        </summary>
        <div className="mt-2 space-y-2 pl-0">
          <ActionForm action={factAction} hidden={{ op: "edit", factId: f.id }} className="space-y-1.5">
            <Input name="label" defaultValue={f.label} />
            <Textarea name="value" rows={2} defaultValue={f.value} />
            <Submit variant="secondary">Save</Submit>
          </ActionForm>
          <div className="flex gap-2">
            {f.status === "pending_review" && <ActionButton action={factAction} hidden={{ op: "confirm", factId: f.id }} variant="primary">Confirm</ActionButton>}
            <ActionButton action={factAction} hidden={{ op: "toggle_private", factId: f.id }} variant="ghost">{f.is_private ? "Make shareable" : "Mark private"}</ActionButton>
            <ActionButton action={factAction} hidden={{ op: "delete", factId: f.id }} variant="ghost">Delete</ActionButton>
          </div>
        </div>
      </details>
    </li>
  );
}
