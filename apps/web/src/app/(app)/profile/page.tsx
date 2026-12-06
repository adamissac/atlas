import Link from "next/link";
import * as core from "@atlas/core";
import { factAction, linksAction, memoryAction, updateProfileAction } from "@/app/actions";
import { ActionButton, ActionForm, Submit } from "@/components/action-form";
import { ChatGPTImport } from "@/components/chatgpt-import";
import { Uploader } from "@/components/uploader";
import { Badge, Card, CardHeader, Field, Input, PageHeader, SectionTabs, Textarea } from "@/components/ui";
import { label } from "@/lib/format";
import { requireSession } from "@/lib/session";

export const metadata = { title: "Memory" };

/** Everything Atlas remembers about its owner, in one place, each item open to correction, a pause, or deletion. */
export default async function Memory() {
  const s = await requireSession();
  const sql = core.db();
  const [{ profile }, items, docs] = await Promise.all([core.getProfile(sql, s.workspaceId), core.listMemory(sql, s.workspaceId), core.listDocuments(sql, s.workspaceId)]);
  const p = profile as { full_name?: string; headline?: string; signature?: string; writing_preferences?: string };
  const resume = docs.find((d) => d.is_default_resume);
  const facts = items.filter((m) => m.kind === "fact");
  const pending = items.filter((f) => f.status === "pending_review");
  const confirmed = facts.filter((f) => f.status === "confirmed");
  const rules = items.filter((m) => (m.kind === "preference" || m.kind === "instruction") && m.status === "confirmed");
  const never = items.filter((m) => m.kind === "exclusion");
  const examples = items.filter((m) => m.kind === "example");
  const link = (name: string) => confirmed.find((f) => f.section === "links" && f.label === name)?.value ?? "";
  const named: readonly string[] = core.PROFILE_LINKS;
  const bySection = core.PROFILE_SECTIONS.map((sec) => [sec, confirmed.filter((f) => f.section === sec && !(sec === "links" && named.includes(f.label)))] as const).filter(([, fs]) => fs.length);
  return (
    <>
      <PageHeader title="Library" actions={<Link href="/api/memory/export" prefetch={false} className="text-xs text-muted underline hover:text-fg">Download everything here</Link>} />
      <SectionTabs section="library" active="/profile" />
      <div className="mx-auto max-w-3xl space-y-4">
        <p className="text-[13px] text-muted">This is what Atlas knows about you. For each email or question it picks the few things that fit, not all of it. You can fix, pause or delete anything. Atlas does not see your ChatGPT history; it knows only what is on this page.</p>

        <Card>
          <CardHeader title="Résumé" sub="Atlas reads the parts that fit each recipient, so emails can mention your real work" />
          <div className="space-y-3 p-4">
            {resume
              ? <p className="text-[13px]"><Link href={`/files?doc=${resume.id}`} className="font-medium hover:text-accent">{resume.title}</Link> <span className="text-muted">· main résumé</span></p>
              : <p className="text-[13px] text-warn">No résumé yet, so emails can only use the facts below</p>}
            <Uploader category="resume" replace={resume?.id} compact label={resume ? "Upload a newer version" : "Upload your résumé (PDF or Word)"} />
          </div>
        </Card>

        {pending.length > 0 && (
          <Card>
            <CardHeader title={`${pending.length} ${pending.length === 1 ? "thing" : "things"} to check`} sub="Atlas uses these only after you confirm them. Open one to fix or delete it"
              action={<ActionButton action={factAction} hidden={{ op: "confirm_all" }} variant="primary">Confirm all</ActionButton>} />
            <ul className="divide-y divide-line">{pending.map((f) => <Row key={f.id} m={f} />)}</ul>
          </Card>
        )}

        <Card>
          <CardHeader title="Bring it in from ChatGPT" sub="Connecting ChatGPT lets Atlas use your plan. OpenAI does not let any app read your chats or saved memories, so paste them here" />
          <ActionForm action={memoryAction} hidden={{ op: "extract" }} resetOnSuccess className="space-y-3 p-4">
            <ol className="list-decimal space-y-1 pl-4 text-xs text-muted">
              <li>Your saved memories: in ChatGPT open Settings, Personalization, Memory, Manage. Copy the list and paste it below.</li>
              <li>A chat that knows you well: open it, select all, copy, paste. Or ask ChatGPT “list everything you know about me” and paste the answer.</li>
            </ol>
            <Textarea name="text" rows={5} required placeholder="Paste here. Atlas pulls out the lasting facts and preferences about you. You check each one before it is used" />
            <Submit variant="secondary">Find what to remember</Submit>
          </ActionForm>
          <ChatGPTImport />
        </Card>

        <Card>
          <CardHeader title="How you like things" sub="Preferences and standing instructions. Atlas follows them every time; a project's own rule wins inside that project" />
          <ul className="divide-y divide-line">
            {rules.map((m) => <Row key={m.id} m={m} />)}
            {!rules.length && <li className="px-4 py-3 text-[13px] text-muted">Nothing yet. Tell Ask Atlas “remember i like short follow-ups”, or add one here</li>}
          </ul>
          <ActionForm action={memoryAction} hidden={{ op: "add", kind: "preference" }} resetOnSuccess className="flex gap-2 border-t border-line p-4">
            <div className="min-w-0 flex-1"><Input name="text" placeholder="e.g. keep emails under 150 words, no exclamation marks" required /></div>
            <Submit variant="secondary">Add</Submit>
          </ActionForm>
        </Card>

        <Card>
          <CardHeader title="Never mention" sub="An email that mentions one of these is blocked until it is fixed" />
          <ul className="divide-y divide-line">
            {never.map((m) => <Row key={m.id} m={m} />)}
            {!never.length && <li className="px-4 py-3 text-[13px] text-muted">Nothing ruled out</li>}
          </ul>
          <ActionForm action={memoryAction} hidden={{ op: "add", kind: "exclusion" }} resetOnSuccess className="flex gap-2 border-t border-line p-4">
            <div className="min-w-0 flex-1"><Input name="text" placeholder="e.g. my GPA" required /></div>
            <Submit variant="secondary">Add</Submit>
          </ActionForm>
        </Card>

        <Card>
          <CardHeader title="Emails that sound like you" sub="New emails match their voice and length. They never reuse the sentences or the facts" />
          <ul className="divide-y divide-line">
            {examples.map((m) => <Row key={m.id} m={m} />)}
            {!examples.length && <li className="px-4 py-3 text-[13px] text-muted">None yet. After you approve an email you like, choose “Save as an example of how I write”. Or paste one you wrote</li>}
          </ul>
          <ActionForm action={memoryAction} hidden={{ op: "add", kind: "example" }} resetOnSuccess className="space-y-2 border-t border-line p-4">
            <Input name="label" placeholder="What it was, e.g. Cold email to a professor" required />
            <Textarea name="text" rows={4} placeholder="Paste an email you wrote and liked" required />
            <Submit variant="secondary">Save example</Submit>
          </ActionForm>
        </Card>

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
            <input type="hidden" name="writing_preferences" value={p.writing_preferences ?? ""} />
            <Submit>Save</Submit>
          </ActionForm>
        </Card>

        {bySection.map(([sec, fs]) => (
          <Card key={sec}>
            <CardHeader title={label(sec)} />
            <ul className="divide-y divide-line">{fs.map((f) => <Row key={f.id} m={f} />)}</ul>
          </Card>
        ))}

        <Card>
          <CardHeader title="Add facts about you" sub="One per line. Paste notes, a bio, or lines from another chat. You check each one before Atlas uses it" />
          <ActionForm action={memoryAction} hidden={{ op: "bulk" }} resetOnSuccess className="space-y-3 p-4">
            <Textarea name="text" rows={4} required placeholder={"Sophomore studying computer science at Example University\nBuilt a 3-joint robot arm and wrote its controller in Python"} />
            <label className="flex items-center gap-2 text-[13px]"><input type="checkbox" name="is_private" /> Private: keep for me, never send to the AI</label>
            <Submit variant="secondary">Add for checking</Submit>
          </ActionForm>
        </Card>
      </div>
    </>
  );
}

function Row({ m }: { m: core.MemoryItem }) {
  const long = m.kind === "example";
  return (
    <li className="px-4 py-3 text-[13px]">
      <details>
        <summary className="flex cursor-pointer list-none flex-wrap items-start gap-x-3 gap-y-1">
          {(m.kind === "fact" || long) && <span className="w-full font-medium sm:w-40 sm:shrink-0">{m.label}</span>}
          {!long && (m.kind !== "fact" || m.value !== m.label) && <span className={m.enabled ? "min-w-0 flex-1 whitespace-pre-wrap" : "min-w-0 flex-1 whitespace-pre-wrap text-muted line-through"}>{m.value}</span>}
          {long && <span className="min-w-0 flex-1 truncate text-muted">{m.value.replace(/\s+/g, " ").slice(0, 120)}</span>}
          {m.project_title && <Badge>Only in {m.project_title}</Badge>}
          {m.is_private && <Badge tone="warn">Private</Badge>}
          {!m.enabled && <Badge>{m.superseded_by ? "Replaced by a newer one" : "Paused"}</Badge>}
        </summary>
        <div className="mt-3 space-y-2">
          <ActionForm action={memoryAction} hidden={{ op: "edit", id: m.id }} className="space-y-2">
            <Textarea name="text" rows={long ? 8 : 2} defaultValue={m.value} />
            <Submit variant="secondary">Save</Submit>
          </ActionForm>
          <div className="flex flex-wrap items-center gap-2">
            {m.status === "pending_review" && <ActionButton action={factAction} hidden={{ op: "confirm", factId: m.id }} variant="primary">Confirm</ActionButton>}
            <ActionButton action={memoryAction} hidden={{ op: "toggle", id: m.id }} variant="ghost">{m.enabled ? "Pause" : "Use again"}</ActionButton>
            {m.kind === "fact" && <ActionButton action={factAction} hidden={{ op: "toggle_private", factId: m.id }} variant="ghost">{m.is_private ? "Let the AI use it" : "Make private"}</ActionButton>}
            <ActionButton action={memoryAction} hidden={{ op: "delete", id: m.id }} variant="ghost" confirm="Delete this from memory?">Delete</ActionButton>
            <span className="text-xs text-muted">{m.provenance === "manual" ? "You added this" : m.provenance.startsWith("resume") ? "From your résumé" : m.provenance === "assistant" ? "You told Ask Atlas" : m.provenance.startsWith("draft") ? "From an email you approved" : "Pasted by you"}</span>
          </div>
        </div>
      </details>
    </li>
  );
}
