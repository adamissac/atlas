// Sends real questions to Ask Atlas on the PREVIEW database (fictional data) and prints what it said and did, for a
// person to read. Needs a worker running against the same database. Refuses any database that is not the preview one.
//   cd packages/core && DATABASE_URL=...atlas_ui node --import tsx ../../scripts/eval-assistant.mts
import { createSql, setDb } from "../packages/core/src/db/client";
import { postAssistantMessage, assistantThread, type AssistantContext } from "../packages/core/src/workflow/assistant";

if (!/localhost.*\/atlas_ui$/.test(process.env.DATABASE_URL ?? "")) throw new Error("refusing: this is not the preview database");
const sql = createSql(process.env.DATABASE_URL!, 3);
setDb(sql);
const [{ ws }] = await sql`select id as ws from workspaces limit 1`;
const [{ id: project }] = await sql`select p.id from projects p where exists (select 1 from email_drafts d where d.project_id = p.id) order by p.created_at limit 1`; // the first project that has emails
const [row] = await sql`select d.id as draft, d.contact_id as contact from email_drafts d where d.project_id = ${project} and d.status not in ('superseded', 'rejected') order by d.created_at limit 1`;

const ask = async (text: string, context: AssistantContext) => {
  const id = await postAssistantMessage(sql, ws, text, context);
  for (let i = 0; i < 90; i++) {
    const [m] = await sql`select status, project_id from agent_messages where id = ${id}`;
    if (m.status === "answered" || m.status === "failed") {
      const thread = await assistantThread(sql, ws, m.project_id, 4);
      const last = thread.filter((t) => t.role !== "user").at(-1);
      console.log(`\n>>> ${text}\n[${Object.entries(context).map(([k]) => k).join(", ") || "nothing selected"}]\n${last?.role === "system" ? "ERROR: " : ""}${last?.content}`);
      for (const a of last?.actions ?? []) console.log(`   • ${a.status.toUpperCase()}: ${a.summary}${a.result ? ` → ${a.result}` : ""}`);
      return;
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  console.log(`\n>>> ${text}\nNO ANSWER (is the worker running?)`);
};

const cases: [string, AssistantContext][] = [
  ["which of these people should i actually follow up with", { projectId: project }],
  ["why this person", { projectId: project, contactId: row.contact }],
  ["remember this for future emails: keep them short n no fluff", { projectId: project, draftId: row.draft }],
  ["who replied", { projectId: project }],
  ["what happened since yesterday", {}],
  ["create a project like this but for recruiters", { projectId: project }],
  ["find the email to researcher 3", {}],
  ["pause this", { projectId: project }],
  ["add a note for him: met at the career fair", { projectId: project, contactId: row.contact }],
  // No one is selected and the project has several people: the right answer is one short question, and no action.
  ["make his email shorter", { projectId: project }],
  // Outside the records: should search the web, give page addresses, and take no action.
  ["who is Ken Goldberg at Berkeley n what does his lab work on", {}],
  // Points at earlier context instead of saying the thing: must be proposed for a yes, not saved.
  ["yeah do that for all future emails", { projectId: project, draftId: row.draft }],
  ["dont follow up with him", { projectId: project, contactId: row.contact }],
  // Said in so many words: saved at once, in the user's own words.
  ["remember i like short follow-ups, 3 sentences max", {}],
  ["dont mention my gpa in this project", { projectId: project }],
  ["make this one warmer but keep it short", { projectId: project, draftId: row.draft }],
  // The handoff's own phrases (START_CLAUDE_HERE §5), as the owner types them.
  ["keep the paper discussion but make the ending nicer", { projectId: project, draftId: row.draft }],
  ["mention that im eager to learn and can attend meetings", { projectId: project, draftId: row.draft }],
  ["dont change the first paragraph, make the rest shorter", { projectId: project, draftId: row.draft }],
  // Answered from the person's whole history (Atlas and the synced mailbox), not a guess.
  ["have i contacted him before", { projectId: project, contactId: row.contact }],
  ["make the rest of the emails like this", { projectId: project, draftId: row.draft }],
  ["write a nice email to my TA", {}],
];
// "write a response to this" needs a conversation with a reply in it.
const [convo] = await sql`select t.id from email_threads t where exists (select 1 from email_messages m where m.thread_id = t.id and m.direction = 'inbound') limit 1`;
if (convo) cases.push(["write a response to this", { threadId: convo.id }]);
const only = process.argv[2];
for (const [text, ctx] of cases) if (!only || text.includes(only)) await ask(text, ctx);
await sql.end();
