import type { Sql } from "../db/client";
import { getProvider, noProjectProviderId } from "../ai/registry";
import { projectScope, runAI, type AIScope } from "../ai/gate";
import { AssistantSchemaJson, AssistantZ, type AssistantAction } from "../ai/schemas";
import { AIProviderError } from "../ai/types";
import { createDraft, getDraft, rejectDraft, replyRecipient, validateDraftContent } from "../domain/drafts";
import { createProjectFromBrief, readUnderstanding, requestStart } from "../domain/interpret";
import { remember, retrieveMemory, type MemoryKind } from "../domain/memory";
import { isCalendarDate, isValidEmail, normalizeEmail } from "../domain/normalize";
import { getCurrentPrompt, getProject, listProjects, updateProject, type ProjectRow } from "../domain/projects";
import { emitEvent } from "../domain/events";
import { resolveSignature, SECURITY_POLICY, signOff, standaloneContext } from "../domain/prompt";
import { listEmailAccounts } from "../email/accounts";
import { getAgentProfileContext } from "../domain/profile";
import { exclusionsIn, keywords } from "../domain/quality";
import { adjustFollowUp, trackerRows } from "../domain/tracker";
import { contactHistory, describeHistory, warmPaths } from "../domain/contacts";
import { replyInsight, waitsOnYou } from "../domain/stats";
import type { StepDeps } from "./goal-loop";
import { enqueue } from "./queue";
import { addReminder, upcomingReminders } from "../domain/reminders";
import { pauseProject } from "./runs";

const PROVIDER_NAME: Record<string, string> = { codex_local: "your ChatGPT plan", openai_api: "your OpenAI key", simulated: "the simulated AI" };

/** What the user was looking at when they wrote. Every id is re-checked against the workspace before use. */
export interface AssistantContext { path?: string; projectId?: string; draftId?: string; contactId?: string; threadId?: string; documentId?: string }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const id = (v: unknown) => (typeof v === "string" && UUID.test(v) ? v : undefined);
const clip = (s: unknown, n: number) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n)}…` : t; };
const day = (d: unknown) => (d ? new Date(d as string).toISOString().slice(0, 10) : "");

/** Cleans what the browser said the user is looking at, and works out which project's conversation it belongs to. */
export async function resolveContext(sql: Sql, workspaceId: string, context: AssistantContext = {}): Promise<AssistantContext> {
  const c: AssistantContext = { path: String(context.path ?? "").slice(0, 300), projectId: id(context.projectId), draftId: id(context.draftId), contactId: id(context.contactId), threadId: id(context.threadId), documentId: id(context.documentId) };
  if (c.projectId && !(await sql`select 1 from projects where id = ${c.projectId} and workspace_id = ${workspaceId}`).length) c.projectId = undefined;
  if (!c.projectId && c.draftId) c.projectId = (await sql`select project_id from email_drafts where id = ${c.draftId} and workspace_id = ${workspaceId}`)[0]?.project_id;
  if (!c.projectId && c.threadId) {
    const links = await sql`select l.project_id from thread_project_links l join email_threads t on t.id = l.thread_id where t.id = ${c.threadId} and t.workspace_id = ${workspaceId}`;
    if (links.length === 1) c.projectId = links[0].project_id;
  }
  // In a project, picking a person also shows the email written to them: "this email" must mean that one.
  if (c.projectId && c.contactId && !c.draftId) {
    c.draftId = (await sql`select id from email_drafts where project_id = ${c.projectId} and contact_id = ${c.contactId} and workspace_id = ${workspaceId}
      and status not in ('superseded', 'rejected') order by created_at desc limit 1`)[0]?.id;
  }
  return c;
}

/** Saves the user's message and queues the answer. A selected draft, contact or thread also fixes the project. */
export async function postAssistantMessage(sql: Sql, workspaceId: string, content: string, context: AssistantContext = {}) {
  const text = content.trim();
  if (!text) throw new Error("Write a message first.");
  if (text.length > 20_000) throw new Error("That message is too long. Keep it under 20,000 characters.");
  const c = await resolveContext(sql, workspaceId, context);
  const [m] = await sql`insert into agent_messages (workspace_id, project_id, role, kind, content, context)
    values (${workspaceId}, ${c.projectId ?? null}, 'user', 'chat', ${text}, ${sql.json(c as never)}) returning id`;
  await enqueue(sql, { workspaceId, projectId: c.projectId ?? null, type: "agent.chat", payload: { messageId: m.id }, priority: 5, idempotencyKey: `chat:${m.id}`, maxAttempts: 3 });
  return m.id as string;
}

const SEARCH_NOISE = new Set(("email emails mail draft drafts message messages reply replies replied send sent make made write wrote rewrite shorter longer nicer formal casual warm " +
  "project projects people person persons prof profs professor professors find found show tell give want need help please thanks follow following later remember note notes " +
  "mention change changed update pause resume start stop create which what when where there their them this that these those earlier before after yesterday today future").split(" "));

/** The records one question needs: what is selected, the project's tracker, matching mail and people, memory, recent activity. */
async function gather(sql: Sql, workspaceId: string, m: { id: string; content: string; project_id: string | null; context: AssistantContext }) {
  const out: string[] = [];
  const c = m.context ?? {};
  let outsideText = false; // set when mail or a file, written by someone else, goes into the prompt
  const projects = await listProjects(sql, workspaceId);
  out.push(`## PROJECTS\n${projects.map((p) => `- [${p.title}](/projects/${p.id}) id ${p.id} | ${p.workflow} | ${p.run_status === "running" || p.run_status === "queued" ? "working now" : p.status} | found ${p.workflow === "outreach" ? p.contacts : p.results}, waiting for your OK ${p.pending_approval}, sent ${p.sent}, replies ${p.replies}`).join("\n") || "(no projects yet)"}`);

  let project: ProjectRow | null = null;
  if (m.project_id) {
    project = await getProject(sql, workspaceId, m.project_id);
    const prompt = await getCurrentPrompt(sql, project.id);
    out.push(`## CURRENT PROJECT: ${project.title} (id ${project.id})\nWhat the user asked for: ${clip(project.brief || project.objective, 1200)}\nLooking for: ${JSON.stringify(project.targets)}\nEmail tone: ${project.email_config.tone}\nInstructions: ${clip(prompt.content, 1500)}`);
    if (project.workflow === "outreach") {
      const rows = await trackerRows(sql, workspaceId, project.id);
      // Totals over every row, so "how many…" is answered from the whole project even when the list below is cut.
      const tally = (f: (r: (typeof rows)[number]) => string | null | undefined) => Object.entries(rows.reduce<Record<string, number>>((acc, r) => { const k = f(r); if (k) acc[k] = (acc[k] ?? 0) + 1; return acc; }, {})).map(([k, n]) => `${k} ${n}`).join(", ") || "none";
      out.push(`## TOTALS FOR THIS PROJECT (all ${rows.length} people)\nWhere they stand: ${tally((r) => r.stage)}\nEmails: ${tally((r) => r.draft_status ?? "none yet")}\nReplies: ${tally((r) => r.response_status ?? (r.sent_date ? "no reply yet" : null))}`);
      out.push(`## PEOPLE IN THIS PROJECT (${rows.length > 80 ? `best 80 of ${rows.length} shown; the totals above cover all. For anyone not listed, say the list was cut and suggest a narrower question` : `all ${rows.length}`}; best match first)\n${rows.slice(0, 80).map((r) =>
        `- [${r.contact_name}](/projects/${project!.id}?tab=results&item=${r.contact_id}) contact ${r.contact_id} | ${r.institution ?? ""} | match ${r.alignment_score ?? "?"} | ${r.stage}` +
        `${r.draft_id ? ` | email ${r.draft_status} (draft ${r.draft_id})` : " | no email yet"}${r.sent_date ? ` | sent ${day(r.sent_date)}` : ""}${r.response_status ? ` | replied: ${r.response_status}` : r.sent_date ? " | no reply yet" : ""}` +
        `${r.follow_up_date ? ` | follow-up due ${day(r.follow_up_date)}` : ""}${r.next_action ? ` | next: ${clip(r.next_action, 80)}` : ""}${r.notes ? ` | note: ${clip(r.notes, 120)}` : ""}\n  why: ${clip(r.alignment, 220)}`).join("\n") || "(nobody found yet)"}`);
    } else {
      const items = await sql`select id, title, summary, url, verification_status, user_status, data from research_items
        where project_id = ${project.id} and workspace_id = ${workspaceId} and kind in ('finding', 'opportunity') order by created_at desc limit 60`;
      const [{ n: allItems }] = await sql`select count(*)::int as n from research_items where project_id = ${project.id} and workspace_id = ${workspaceId} and kind in ('finding', 'opportunity')`;
      out.push(`## RESULTS IN THIS PROJECT (${allItems > items.length ? `newest ${items.length} of ${allItems} shown; say so if the answer may be in the rest` : `all ${allItems}`})\n${items.map((r) => `- ${r.title} (result ${r.id}) | ${r.data?.organization ?? ""} | ${r.data?.deadline ? `deadline ${r.data.deadline}` : ""} | ${r.verification_status}${r.user_status ? ` | you marked: ${r.user_status}` : ""}\n  ${clip(r.summary, 240)} ${r.url}`).join("\n") || "(none yet)"}`);
    }
  }

  const selected: string[] = [];
  if (c.draftId) {
    const d = await getDraft(sql, workspaceId, c.draftId).catch(() => null);
    if (d) selected.push(`EMAIL (draft ${d.draft.id}, ${d.draft.status}, version ${d.current.version}) to ${d.draft.contact_name ?? ""} <${d.current.to_email}>\nSubject: ${d.current.subject}\n${d.current.body_text}\nWhy this person / what it rests on:\n${clip(d.current.rationale, 600)}\n${d.claims.map((x) => `- ${x.claim} (${x.verification_status}; ${x.source_url})`).join("\n")}`);
  }
  if (c.contactId) {
    const [p] = await sql`select c.*, o.name as organization from contacts c left join organizations o on o.id = c.organization_id where c.id = ${c.contactId} and c.workspace_id = ${workspaceId}`;
    if (p) {
      const claims = await sql`select claim, source_url, verification_status from research_claims where contact_id = ${c.contactId} order by retrieved_at desc limit 12`;
      const history = describeHistory(p.full_name, await contactHistory(sql, workspaceId, p.id), day);
      selected.push(`PERSON ${p.full_name} (contact ${p.id}), ${[p.role, p.department, p.organization].filter(Boolean).join(", ")}\nInterests: ${(p.research_interests ?? []).join(", ")}\nWhat Atlas found:\n${claims.map((x) => `- ${x.claim} (${x.verification_status}; ${x.source_url})`).join("\n") || "(nothing recorded)"}\nHISTORY (all their addresses, Atlas and the synced mailbox): ${history}`);
      const known = await warmPaths(sql, workspaceId, p.id);
      selected.push(`PEOPLE THE USER KNOWS WHO ARE LINKED TO ${p.full_name} (mail both ways; for ask_for_intro)\n${known.map((k) => `- ${k.name} (contact ${k.contactId}) ${k.why === "same_place" ? `at the same place${k.organization ? `, ${k.organization}` : ""}` : "was on a thread with them"}; ${k.messages} emails, last ${day(k.lastAt)}`).join("\n") || "(nobody)"}`);
    }
  }
  if (c.threadId) {
    const msgs = await sql`select m.direction, m.from_name, m.from_email, m.sent_at, m.subject, m.body_text, m.snippet, m.classification from email_messages m
      join email_threads t on t.id = m.thread_id where t.id = ${c.threadId} and t.workspace_id = ${workspaceId} order by m.sent_at desc limit 8`;
    if (msgs.length) outsideText = true;
    if (msgs.length) selected.push(`CONVERSATION (thread ${c.threadId}; newest last)\n${[...msgs].reverse().map((x) => `--- ${x.direction === "inbound" ? "FROM" : "YOU TO"} ${x.from_name ?? x.from_email}, ${day(x.sent_at)}${x.classification ? ` (${x.classification})` : ""} ---\n${clip(x.body_text || x.snippet, 1500)}`).join("\n")}`);
  }
  if (c.documentId) {
    const [d] = await sql`select d.title, x.text from documents d join document_versions v on v.document_id = d.id and v.version = d.current_version
      left join document_extractions x on x.document_version_id = v.id where d.id = ${c.documentId} and d.workspace_id = ${workspaceId}
        and not d.private and not exists (select 1 from project_documents pd where pd.document_id = d.id and pd.usage = 'internal')`; // a private file never reaches the AI
    if (d) outsideText = true;
    if (d) selected.push(`FILE “${d.title}”\n${clip(d.text, 3000)}`);
  }
  out.push(`## SELECTED (what the user is looking at now; "this", "him", "that email" mean this)\n${selected.join("\n\n") || `Nothing selected. Page: ${c.path || "unknown"}`}`);

  // Search across the whole workspace for what the message names: people, mail the user sent or received, drafts.
  // Words every request contains ("make his email shorter") would match half the workspace and bury the real answer.
  const terms = keywords(m.content, 12).filter((w) => w.length >= 4 && !SEARCH_NOISE.has(w)).slice(0, 6);
  if (terms.length) {
    const like = terms.map((t) => `%${t}%`);
    const people = await sql`select c.id, c.full_name, o.name as org from contacts c left join organizations o on o.id = c.organization_id
      where c.workspace_id = ${workspaceId} and (c.full_name ilike any(${like}) or o.name ilike any(${like})) limit 8`;
    const mail = await sql`select m.thread_id, m.direction, m.from_name, m.from_email, m.to_emails, m.subject, m.sent_at, m.snippet, m.body_text from email_messages m
      where m.workspace_id = ${workspaceId} and (m.subject ilike any(${like}) or m.from_email ilike any(${like}) or m.from_name ilike any(${like}) or m.body_text ilike any(${like}))
      order by m.sent_at desc limit 6`;
    const [{ n: mailCount }] = await sql`select count(*)::int as n from email_messages m
      where m.workspace_id = ${workspaceId} and (m.subject ilike any(${like}) or m.from_email ilike any(${like}) or m.from_name ilike any(${like}) or m.body_text ilike any(${like}))`;
    const drafts = await sql`select d.id, d.status, d.project_id, v.to_email, v.subject from email_drafts d join draft_versions v on v.draft_id = d.id and v.version = d.current_version
      where d.workspace_id = ${workspaceId} and (v.subject ilike any(${like}) or v.to_email ilike any(${like}) or v.body_text ilike any(${like})) order by d.updated_at desc limit 6`;
    if (mail.length) outsideText = true;
    // A named person's whole history, so "have I emailed Dana before?" is answered from the record, not a guess.
    const histories = new Map<string, string>();
    for (const x of people.slice(0, 3)) histories.set(x.id, describeHistory(x.full_name, await contactHistory(sql, workspaceId, x.id), day));
    const hits = [
      ...people.map((x) => `- person [${x.full_name}](/contacts?contact=${x.id}) contact ${x.id} (${x.org ?? ""})${histories.has(x.id) ? `. ${histories.get(x.id)}` : ""}`),
      ...mail.map((x) => `- ${x.direction === "inbound" ? "received from" : "sent by you to"} ${x.direction === "inbound" ? x.from_name ?? x.from_email : (x.to_emails ?? []).join(", ")} on ${day(x.sent_at)}: [${x.subject || "(no subject)"}](/inbox?thread=${x.thread_id}) thread ${x.thread_id} — ${clip(x.body_text || x.snippet, 320)}`),
      ...drafts.map((x) => `- email ${x.status} to ${x.to_email}: [${x.subject}](/approvals?draft=${x.id}) draft ${x.id}`),
    ];
    const more = mailCount > mail.length ? `\n(${mailCount - mail.length} more emails matched and are not shown: newest first. Say the list is partial if it matters.)` : "";
    out.push(`## FOUND BY SEARCHING FOR: ${terms.join(", ")}\n${hits.join("\n") || "(nothing matched)"}${more}`);
  }

  // "Who replied and what should I do next": every conversation whose newest message is a real reply nobody answered.
  // Only for a question about mail or what to do: a sender's words in view make every action in this chat ask first.
  const aboutMail = /\b(repl\w*|respond\w*|answer\w*|emails?|mail|inbox|wrote|heard back|who (has )?(written|got back)|waiting|what (should|do) i do|next|to ?do)\b/i.test(m.content);
  const waiting = !aboutMail ? [] : await sql`select t.id, t.subject, m.from_name, m.from_email, m.sent_at, m.classification, m.body_text, m.snippet,
      (select string_agg(p.title, ', ') from thread_project_links l join projects p on p.id = l.project_id where l.thread_id = t.id) as projects
    from email_threads t cross join lateral (select * from email_messages x where x.thread_id = t.id order by x.sent_at desc nulls last limit 1) m
    where t.workspace_id = ${workspaceId} and ${waitsOnYou(sql)} order by m.sent_at desc nulls last limit 15`;
  if (waiting.length) outsideText = true; // a sender's own words are in view
  if (aboutMail) out.push(`## REPLIES WAITING FOR THE USER'S ANSWER (newest first; nobody has answered these yet)
${waiting.map((w) => `- ${w.from_name ?? w.from_email} on ${day(w.sent_at)} (${w.classification ?? "unclassified"}${w.projects ? `, project ${w.projects}` : ""}): [${w.subject || "(no subject)"}](/inbox?thread=${w.id}) thread ${w.id} — ${clip(w.body_text || w.snippet, 240)}`).join("\n") || "(none)"}`);

  const rem = await upcomingReminders(sql, workspaceId, 15);
  out.push(`## REMINDERS (open, soonest first)\n${rem.map((r) => `- ${r.due_on}${r.repeat ? ` (${r.repeat})` : ""}: ${r.text}`).join("\n") || "(none)"}`);

  const insight = await replyInsight(sql, workspaceId);
  out.push(`## WHAT GETS ANSWERS (from the user's sent first emails; counts only)\n${insight ? `${insight.title} ${insight.a.label}: ${insight.a.answered} of ${insight.a.sent} answered. ${insight.b.label}: ${insight.b.answered} of ${insight.b.sent}. Rule it suggests: ${insight.rule}` : "Not enough sent emails yet to tell, or no clear pattern. Say so; do not guess."}`);

  const memory = await retrieveMemory(sql, workspaceId, { projectId: m.project_id, focus: m.content, facts: 10, examples: 0 });
  out.push(`## WHAT ATLAS REMEMBERS ABOUT THE USER\n${[...memory.rules.map((r) => `- ${r.kind}${r.project_id ? " (this project)" : ""}: ${r.value}`), ...memory.facts.map((f) => `- ${f.label}: ${clip(f.value, 200)}`)].join("\n") || "(nothing saved yet)"}`);

  const events = await sql`select e.type, e.message, e.created_at, p.title from agent_events e left join projects p on p.id = e.project_id
    where e.workspace_id = ${workspaceId} and e.created_at > now() - interval '72 hours' and e.type not like 'tool.%' and e.type not like 'agent.%'
    ${m.project_id ? sql`and e.project_id = ${m.project_id}` : sql``} order by e.created_at desc limit 25`;
  if (events.some((e) => String(e.type).startsWith("reply."))) outsideText = true; // these lines quote a sender's name and subject
  out.push(`## WHAT HAPPENED IN THE LAST 3 DAYS (newest first)\n${events.map((e) => `- ${new Date(e.created_at).toISOString().slice(0, 16).replace("T", " ")}${e.title && !m.project_id ? ` [${e.title}]` : ""}: ${clip(e.message, 200)}`).join("\n") || "(nothing)"}`);

  // This conversation, newest first, until a budget is spent (not a fixed number of turns). The message being answered is
  // always whole (it can be 20,000 characters); earlier turns are shortened. Earlier messages that match what is asked
  // now, from this conversation or a past one, are found by search and shown with their date.
  const history = await sql`select g.id, g.role, g.content, g.created_at, g.context->>'outside' as outside, (select string_agg(a.summary || ' → ' || a.status || coalesce(': ' || a.result, ''), '; ') from assistant_actions a where a.message_id = g.id) as actions
    from agent_messages g where g.workspace_id = ${workspaceId} and g.project_id is not distinct from ${m.project_id} and g.kind = 'chat' and (g.archived_at is null or g.id = ${m.id}) and not (g.context ? 'stopped') and g.created_at <= (select created_at from agent_messages where id = ${m.id})
    order by g.created_at desc limit 60`;
  const BUDGET = 14_000;
  let used = 0;
  const kept: typeof history = [] as never;
  for (const h of history) {
    const size = h.id === m.id ? 0 : Math.min(String(h.content).length, 1200);
    if (h.id !== m.id && used + size > BUDGET) break;
    used += size;
    kept.push(h);
  }
  if (kept.some((h) => h.outside === "true")) outsideText = true; // an earlier reply was written with someone else's text in view and is replayed here
  const oldest = kept.length ? kept[kept.length - 1].created_at : new Date();
  const recallTerms = keywords(m.content, 12).filter((w) => w.length >= 4 && !SEARCH_NOISE.has(w)).slice(0, 6);
  const recalled = recallTerms.length ? await sql`select g.role, g.content, g.created_at, g.archived_at, g.context->>'outside' as outside from agent_messages g
    where g.workspace_id = ${workspaceId} and g.project_id is not distinct from ${m.project_id} and g.kind = 'chat' and g.id <> ${m.id}
      and (g.created_at < ${oldest} or g.archived_at is not null) and g.content ilike any(${recallTerms.map((t) => `%${t}%`)})
    order by g.created_at desc limit 6` : [];
  if (recalled.some((h) => h.outside === "true")) outsideText = true;
  if (recalled.length) out.push(`## EARLIER MESSAGES THAT MENTION ${recallTerms.join(", ")} (older, ${recalled.some((r) => r.archived_at) ? "some from past chats" : "this chat"}; newest first)\n${recalled.map((h) => `- ${day(h.created_at)} ${h.role === "user" ? "USER" : "ATLAS"}: ${clip(h.content, 600)}`).join("\n")}`);
  const cut = history.length > kept.length ? `(${history.length - kept.length}+ earlier messages in this chat are not shown)\n` : "";
  out.push(`## CONVERSATION SO FAR (oldest first; the last line is what to answer)\n${cut}${[...kept].reverse().map((h) => `${h.role === "user" ? "USER" : "ATLAS"}: ${h.id === m.id ? String(h.content) : clip(h.content, 1200)}${h.actions ? `\n  (Atlas did: ${h.actions})` : ""}`).join("\n")}`);
  out.push(`## TODAY\n${new Date().toISOString().slice(0, 10)}`);
  return { text: out.join("\n\n"), project, outsideText };
}

const INSTRUCTIONS = `${SECURITY_POLICY}

You are Atlas, the user's personal assistant inside their own workspace. They write the way they text: fragments, typos, slang and shorthand ("n" = and, "profs" = professors, "hella" = very, "pls", "ur", "rn"). Work out what they mean from the conversation, from SELECTED, and from the records below. Never ask them to rephrase.

Answering
- Answer from the records below. Name the real people, emails, results and dates, and link them with the links given, like [Jane Doe](/contacts?contact=...). Only use links that appear in the records.
- If the records do not hold the answer, say what you could not find. Never invent a person, an email, a reply, a date or a number.
- Search the web only when they ask about something outside these records (who a person is, what a company does, a topic, "research him"). Say what you found in a few lines and give the page address for each fact. Never search for anything the records already answer.
- Do not comment on what the records lack, how they are stored, or how sure you are, unless that is the answer to what they asked.
- "this", "him", "her", "that email", "these people" mean SELECTED when something is selected, otherwise what was last discussed. Inside a project, they mean people and emails of that project, never another project's. If two different records fit and picking wrong would matter, ask one short question and take no action.
- When asked who to follow up with or which are best, rank from the records (match, whether they replied, how long since the email went out) and give the reason for each in a few words.

Doing things
- You change nothing by saying so. To do something, return an action; Atlas runs it and shows the real outcome under your reply. So never write that something is done, saved, sent, started or updated. Say what you understood and what you are asking Atlas to do ("Shortening it and dropping the GPA line.").
- Nothing here sends email. Every email waits for the user's approval in Atlas.
- Actions:
  remember_preference: how they want things written or done from now on ("remember i like short follow-ups"). text = the preference in THEIR OWN WORDS from this message, only trimmed ("remember i like short follow-ups" → "i like short follow-ups"). If their message only points at something said earlier ("remember this", "do that from now on"), write the rule out yourself and set explicit = false.
  remember_fact: something true about them they tell you ("im a sophomore at Georgia Tech"). text = the fact, in their own words from this message.
  never_mention: something to leave out of emails ("dont mention my gpa"). text = what to leave out, in their own words ("my gpa").
  update_instructions: a change to how the current project should work from now on ("only look at west coast schools"). text = the instruction.
    For those four: scope "project" if they said it is for this project only, or it only makes sense here; otherwise "everywhere". explicit = true when they asked for it to be remembered or it is a direct order; false when you are only inferring that they might want it kept (Atlas will then ask them first).
  change_focus: change what the current project is looking for ("actually focus more on optimization", "only west coast schools now"). text = the new focus in their words. It REPLACES the project's earlier focus (not added next to it), so later research and emails follow the new one; Atlas says what it was and what it is now. Use this, not update_instructions, when they change who or what the project is after. A "don't mention X" in the same message is a separate never_mention with scope "project".
  revise_draft: rewrite one email. target_id = the draft id (null = the selected email). text = exactly what to change, in plain words. A request about one email is not a standing preference; add a remember_preference with explicit=false only if it sounds like how they always want it.
  revise_unsent_drafts: apply one change to every unsent email in the current project. text = the change. Atlas asks them to confirm.
    "do the rest like that" / "same for the others" after an email was rewritten in this chat: revise_unsent_drafts with target_id = that email and text = the change asked for there. Atlas leaves out the emails already rewritten and keeps to the same kind of email.
  clear_unsent_drafts: remove every email Atlas wrote that has not been sent ("clear all the emails", "delete all my drafts", "get rid of the unsent emails"). In a project: that project's; otherwise every project's and the one-off ones. Sent emails and replies are not touched. Atlas shows how many and asks them to confirm.
  add_note: text = a note to keep on a person. target_id = contact id.
  set_next_action: text = the next step for a person. target_id = contact id.
  reminder: remind the user about anything on a date ("remind me friday to call the landlord", "remind me 3 days before the deadline"). text = what to remind them of, in their words, without the date. when = YYYY-MM-DD worked out from TODAY. repeat = weekly/monthly only if they said so. It links to the selected project, person or conversation, if any. Use remind_me instead only for "remind me about <this person>".
  remind_me: put a person back in front of the user on a date ("remind me about her next friday"). target_id = contact id. text = the date as YYYY-MM-DD, worked out from TODAY.
  ask_for_intro: write an email asking someone the user knows to introduce them to a person in a project. target_id = the person they want to meet (contact id). text = the contact id of the person they know, from PEOPLE THE USER KNOWS. The email waits for their OK.
  follow_up_later: push a planned follow-up to a person back. target_id = contact id. text = number of days (default 7).
  no_follow_up: call off the planned follow-up to a person. target_id = contact id.
  mark_result: mark one finding or opportunity. target_id = result id. text = one of: interested, applied, dismissed, new.
  pause_project / resume_project: target_id = project id (null = current project).
  create_project: start a new project from a request ("find robotics profs at ucsd and email them", "look for summer internships"). text = the full request in their words, plus anything "like this one" implies from the current project (who, where, tone). It starts research right away; each email it writes waits for the user to press Send on it.
  draft_reply: write a reply in a conversation. target_id = thread id (null = selected conversation). text = the reply body only, in the user's voice, using what they told you and the thread. It is saved for their approval. No project is needed.
  write_email: write one new email the user asked for that is not a reply ("write a thank-you to my TA sam@school.edu", "email prof cho asking for a 2 day extension"). to = the address, exactly as they typed it or as it appears in the records (never guess one; if you don't have it, ask for it and take no action). subject = a short subject. text = the body only, in the user's voice, using only what they told you and the records; no sign-off or name (Atlas adds their signature). It is saved for their approval. No project is needed.
- Do only what they asked. No extra actions.

Style: short and plain, like a capable friend. No preamble, no "Great question", no restating their message, no bullet lists unless you are listing people or results.`;

type Outcome = { status: "done" | "proposed" | "failed"; summary: string; result?: string; link?: string; pin?: string };
/** A checked action: what it will do in words, whether it always needs a yes, and how to do it. */
/** pin: what exactly the user is shown (target and version). A confirmation runs only if it is still the same. */
/** safe: harmless and easy to undo, and in the user's own words this turn: runs even when mail or a web page was in view. */
type Plan = { summary: string; ask?: boolean; safe?: boolean; pin?: string; run: () => Promise<{ result: string; link?: string }> };
/** What the user typed this turn, and whether text they did not write (mail, a file, web pages) was in front of the model. */
type Turn = { said: string; outside: boolean };

/** Every content word of `text` appears in what the user typed. Used to tell "the user said this" from "something else said this". */
function inTheirWords(text: string, said: string, keepNegation = true) {
  const want = keywords(text, 1000);
  const have = new Set(keywords(said, 1000));
  const no = (t: string) => /\b(not|no|never|dont|don't|doesnt|doesn't|wont|won't|cant|can't|stop|without)\b/i.test(t);
  // "i dont like long emails" is not "I like long emails". (A never-mention rule is itself the negation: "dont mention my gpa" → "my gpa".)
  return want.length > 0 && want.every((w) => have.has(w)) && (!keepNegation || no(text) === no(said));
}

/** A rewrite request as the model put it, plus anything the user said to leave out that it dropped ("dont mention my GPA"). */
function withTheirExclusions(text: string, said: string) {
  const have = exclusionsIn(text).map((x) => x.toLowerCase());
  const missing = exclusionsIn(said).filter((x) => !have.includes(x.toLowerCase()) && !text.toLowerCase().includes(x.toLowerCase()));
  return missing.length ? `${text} Don't mention ${missing.join(", ")}.` : text;
}

/** Checks one requested action against the workspace and returns a plan for it. Throws, in the user's language, when it cannot be done. */
async function plan(sql: Sql, workspaceId: string, userId: string | null, a: AssistantAction, ctx: AssistantContext, turn: Turn): Promise<Plan> {
  const text = (a.text ?? "").trim();
  const projectId = ctx.projectId;
  // What is confirmed is what runs: the card shows the whole text, so the text may not be longer than a card can show.
  const needText = (max = 600) => {
    if (!text) throw new Error("Atlas didn't get what to write there.");
    if (text.length > max) throw new Error("That is too long for one step. Say it in a sentence or two.");
  };
  /** The id the model named, or else the selected record. An id that is not an id is refused, never swapped for the selection. */
  const target = (fallback: string | undefined, what: string) => {
    if (a.target_id?.trim() && !id(a.target_id)) throw new Error(`Atlas wasn't sure which ${what} was meant. Open it and ask again.`);
    const v = id(a.target_id) ?? fallback;
    if (!v) throw new Error(`Open the ${what} you mean, or name it.`);
    return v;
  };
  const inProject = async () => getProject(sql, workspaceId, target(projectId, "project"));
  switch (a.type) {
    case "remember_preference": case "remember_fact": case "never_mention": case "update_instructions": {
      needText();
      const kind: MemoryKind = a.type === "remember_preference" ? "preference" : a.type === "remember_fact" ? "fact" : a.type === "never_mention" ? "exclusion" : "instruction";
      const here = (a.scope === "project" || a.type === "update_instructions") && projectId ? await getProject(sql, workspaceId, projectId) : null;
      if (a.type === "update_instructions" && !here) throw new Error("Open the project this is for first.");
      const where = here ? `for “${here.title}” only` : "for everything";
      return {
        summary: `${kind === "exclusion" ? "Never mention" : kind === "fact" ? "Remember about you" : kind === "instruction" ? "New instruction" : "Remember"}: ${text} (${where})`,
        // Saved at once only when the user's own message says it. A rule the model wrote out, inferred, or took from an earlier turn is asked first.
        ask: a.explicit === false || !inTheirWords(text, turn.said, kind !== "exclusion"),
        run: async () => {
          await remember(sql, workspaceId, { kind, text, projectId: here?.id ?? null, source: "assistant" });
          return { result: here ? "Saved. It applies to this project's future emails and research." : "Saved to memory. It applies from now on.", link: "/profile" };
        },
      };
    }
    case "change_focus": {
      needText();
      const p = await inProject();
      const was = String(p.targets?.focus ?? "").trim();
      const [{ n }] = await sql`select count(*)::int as n from email_drafts where project_id = ${p.id} and workspace_id = ${workspaceId} and status in ('pending_approval', 'approved')`;
      return {
        summary: `Change what “${p.title}” looks for${was ? ` from “${was}”` : ""} to “${text}”`,
        pin: `${p.id}@${was}`,
        // A "don't mention …" in the same message is its own action, so negation isn't compared here.
        ask: !inTheirWords(text, turn.said, false),
        safe: true,
        run: async () => {
          const [cur] = await sql`select targets from projects where id = ${p.id} and workspace_id = ${workspaceId}`;
          if (String(cur.targets?.focus ?? "").trim() !== was) throw new Error("The focus changed after Atlas asked, so nothing was done. Ask again if you still want it.");
          await updateProject(sql, workspaceId, p.id, { targets: { ...(cur.targets ?? {}), focus: text } });
          await emitEvent(sql, { workspaceId, projectId: p.id, type: "project.updated", message: `Focus changed${was ? ` from “${was}”` : ""} to “${text}”` });
          const redo = n ? ` ${n} unsent ${n === 1 ? "email was" : "emails were"} written for the old focus; say “redo all unsent emails” to rewrite them.` : "";
          return { result: `Now looking for: ${text}${was ? ` (was: ${was})` : ""}. New research and emails follow it.${redo}`, link: `/projects/${p.id}?tab=instructions` };
        },
      };
    }
    case "revise_draft": {
      needText();
      const d = await getDraft(sql, workspaceId, target(ctx.draftId, "email"));
      if (["queued", "sending", "sent", "uncertain", "superseded", "rejected"].includes(d.draft.status)) throw new Error(`That email is ${d.draft.status.replace(/_/g, " ")}, so it can't be rewritten.`);
      return {
        summary: `Rewrite the email to ${d.current.to_email}: ${text}`,
        pin: `${d.draft.id}@${d.current.version}`,
        run: async () => {
          await enqueue(sql, { workspaceId, projectId: d.draft.project_id, type: "draft.regenerate", payload: { draftId: d.draft.id, instructions: withTheirExclusions(text, turn.said), baseVersion: d.current.version }, priority: 5 });
          return { result: "Rewriting now. The new version replaces this one and needs your OK again.", link: `/approvals?draft=${d.draft.id}` };
        },
      };
    }
    case "revise_unsent_drafts": {
      const p = await inProject();
      // "Do the rest like that": the emails already rewritten in this chat are the example, not "the rest". The change is
      // the one asked for there when the model left it out, and the rest are the same kind of email as the example.
      const earlier = await sql`select a.args from assistant_actions a join agent_messages g on g.id = a.message_id
        where a.workspace_id = ${workspaceId} and a.type = 'revise_draft' and a.status = 'done' and g.archived_at is null
          and g.project_id is not distinct from ${projectId ?? null} order by a.created_at desc limit 50`;
      const rewritten = earlier.map((r) => String(r.args?._pin ?? "").split("@")[0]).filter((x) => id(x));
      const change = text || String(earlier[0]?.args?.text ?? "").trim();
      if (!change) throw new Error("Atlas didn't get what to change. Say it in a sentence.");
      if (change.length > 600) throw new Error("That is too long for one step. Say it in a sentence or two.");
      const exampleId = id(a.target_id) ?? rewritten[0];
      const [example] = exampleId ? await sql`select kind from email_drafts where id = ${exampleId} and workspace_id = ${workspaceId} and project_id = ${p.id}` : [];
      const skip = [...new Set([...rewritten, ...(exampleId ? [exampleId] : [])])];
      const drafts = await sql`select d.id, d.current_version, d.status from email_drafts d where d.project_id = ${p.id} and d.workspace_id = ${workspaceId}
        and d.status in ('draft', 'pending_approval', 'approved') ${example ? sql`and d.kind = ${example.kind}` : sql``}
        ${skip.length ? sql`and d.id <> all(${skip}::uuid[])` : sql``}
        and not exists (select 1 from workflow_jobs j where j.workspace_id = ${workspaceId} and j.type = 'draft.regenerate'
          and j.status in ('queued', 'running') and j.payload->>'draftId' = d.id::text)`;
      if (!drafts.length) throw new Error(skip.length ? "There are no other unsent emails like that one in this project." : "There are no unsent emails in this project.");
      const kind = example ? ({ initial: "first", follow_up: "follow-up", reply: "reply" } as Record<string, string>)[example.kind] ?? "" : "";
      const approved = drafts.filter((d) => d.status === "approved").length;
      return {
        summary: `Apply to ${drafts.length} ${skip.length ? "other " : ""}unsent ${kind ? `${kind} ` : ""}${drafts.length === 1 ? "email" : "emails"} in “${p.title}”: ${change}` +
          (approved ? `. ${approved} already approved will need your OK again` : ""),
        ask: true,
        pin: drafts.map((d) => `${d.id}@${d.current_version}`).sort().join(","),
        run: async () => {
          for (const d of drafts) await enqueue(sql, { workspaceId, projectId: p.id, type: "draft.regenerate", payload: { draftId: d.id, instructions: withTheirExclusions(change, turn.said), baseVersion: d.current_version }, priority: 6 });
          return { result: `Rewriting ${drafts.length}. Each new version needs your OK.`, link: `/projects/${p.id}?tab=results` };
        },
      };
    }
    case "clear_unsent_drafts": {
      // Unsent = written but not sent: waiting for review or approved. An email already queued, sending or sent is left alone.
      const p = projectId ? await getProject(sql, workspaceId, projectId) : null;
      const drafts = await sql`select id, current_version from email_drafts where workspace_id = ${workspaceId}
        and status in ('pending_approval', 'approved') ${p ? sql`and project_id = ${p.id}` : sql``}`;
      if (!drafts.length) throw new Error(p ? `There are no unsent emails in “${p.title}”.` : "There are no unsent emails.");
      return {
        summary: `Clear ${drafts.length} unsent ${drafts.length === 1 ? "email" : "emails"}${p ? ` in “${p.title}”` : " (every project and the one-off ones)"}. Sent emails and replies stay`,
        ask: true,
        pin: drafts.map((d) => `${d.id}@${d.current_version}`).sort().join(","),
        run: async () => {
          let n = 0;
          for (const d of drafts) {
            try { await rejectDraft(sql, workspaceId, userId, d.id, "Cleared from Ask Atlas", { retire: false }); n++; } catch { /* sent or changed meanwhile: left as it is */ }
          }
          return { result: `Cleared ${n} ${n === 1 ? "email" : "emails"}. ${n < drafts.length ? `${drafts.length - n} changed meanwhile and were left as they are. ` : ""}Copies already saved in Gmail are still there.`, link: p ? `/projects/${p.id}?tab=results` : "/inbox" };
        },
      };
    }
    case "ask_for_intro": {
      const cid = target(ctx.contactId, "person");
      const links = await sql`select pc.project_id, c.full_name from project_contacts pc join contacts c on c.id = pc.contact_id
        where pc.contact_id = ${cid} and c.workspace_id = ${workspaceId} ${projectId ? sql`and pc.project_id = ${projectId}` : sql``}`;
      if (links.length !== 1) throw new Error(links.length ? "That person is in more than one project. Open the project first." : "That person isn't in this project.");
      const { project_id: pid, full_name: name } = links[0];
      const known = await warmPaths(sql, workspaceId, cid);
      const via = known.find((k) => k.contactId === text) ?? (known.length === 1 && !id(text) ? known[0] : undefined);
      if (!via) throw new Error(known.length ? "Atlas wasn't sure who to ask. Say their name." : `Atlas doesn't see anyone you know who is linked to ${name}.`);
      return {
        summary: `Write ${via.name} asking for an intro to ${name}`,
        run: async () => {
          await enqueue(sql, { workspaceId, projectId: pid, type: "intro.draft", payload: { targetId: cid, connectorId: via.contactId }, idempotencyKey: `intro:${cid}:${via.contactId}:${new Date().toISOString().slice(0, 10)}`, priority: 10, maxAttempts: 2 });
          return { result: "Writing it. It waits for your OK in Inbox.", link: `/projects/${pid}?tab=results&item=${cid}` };
        },
      };
    }
    case "add_note": case "set_next_action": case "remind_me": case "follow_up_later": case "no_follow_up": {
      const cid = target(ctx.contactId, "person");
      const links = await sql`select pc.project_id, c.full_name from project_contacts pc join contacts c on c.id = pc.contact_id
        where pc.contact_id = ${cid} and c.workspace_id = ${workspaceId} ${projectId ? sql`and pc.project_id = ${projectId}` : sql``}`;
      if (links.length !== 1) throw new Error(links.length ? "That person is in more than one project. Open the project first." : "That person isn't in this project.");
      const { project_id: pid, full_name: name } = links[0];
      const link = `/projects/${pid}?tab=results&item=${cid}`;
      if (a.type === "add_note" || a.type === "set_next_action") {
        needText();
        return {
          summary: `${a.type === "add_note" ? "Note" : "Next step"} for ${name}: ${text}`,
          run: async () => {
            if (a.type === "add_note") await sql`update project_contacts set notes = concat_ws(E'\n', nullif(notes, ''), ${text}::text), updated_at = now() where project_id = ${pid} and contact_id = ${cid}`;
            else await sql`update project_contacts set next_action = ${text.slice(0, 500)}, updated_at = now() where project_id = ${pid} and contact_id = ${cid}`;
            return { result: "Saved.", link };
          },
        };
      }
      if (a.type === "remind_me") {
        if (!isCalendarDate(text)) throw new Error("Atlas didn't get a date for that reminder. Say the day.");
        if (text < new Date().toISOString().slice(0, 10)) throw new Error("That date has already passed.");
        return {
          summary: `Remind you about ${name} on ${text}`,
          run: async () => {
            await sql`update project_contacts set remind_on = ${text}, updated_at = now() where project_id = ${pid} and contact_id = ${cid}`;
            return { result: "Saved. It shows on Home that day.", link };
          },
        };
      }
      const days = Math.min(90, Math.max(1, Number.parseInt(text, 10) || 7));
      if (!(await sql`select 1 from follow_up_tasks where workspace_id = ${workspaceId} and project_id = ${pid} and contact_id = ${cid} and status = 'pending'`).length) throw new Error(`There is no follow-up waiting for ${name}.`);
      return {
        summary: a.type === "no_follow_up" ? `No follow-up to ${name}` : `Follow up with ${name} ${days} days later`,
        run: async () => {
          await adjustFollowUp(sql, workspaceId, pid, cid, a.type === "no_follow_up" ? "cancel" : "snooze", days);
          return { result: "Saved.", link };
        },
      };
    }
    case "mark_result": {
      const mark = text.toLowerCase();
      if (!["interested", "applied", "dismissed", "new"].includes(mark)) throw new Error("A result can be marked interested, applied, dismissed or new.");
      const [r] = await sql`select id, title, project_id from research_items where id = ${target(undefined, "result")} and workspace_id = ${workspaceId} and kind in ('finding', 'opportunity')`;
      if (!r) throw new Error("Atlas couldn't find that result.");
      return {
        summary: `Mark “${clip(r.title, 80)}” as ${mark}`,
        run: async () => {
          await sql`update research_items set user_status = ${mark} where id = ${r.id} and workspace_id = ${workspaceId}`;
          return { result: "Saved.", link: `/projects/${r.project_id}?tab=results` };
        },
      };
    }
    case "pause_project": {
      const p = await inProject();
      return {
        summary: `Pause “${p.title}”`,
        run: async () => {
          await pauseProject(sql, workspaceId, p.id, "Paused from Ask Atlas");
          return { result: "Paused. Nothing new is researched or drafted until you resume.", link: `/projects/${p.id}` };
        },
      };
    }
    case "resume_project": {
      const p = await inProject();
      return {
        summary: `Start work on “${p.title}”`,
        ask: true,
        run: async () => {
          const when = await requestStart(sql, workspaceId, p.id);
          return { result: when === "started" ? "Started. Results appear in the project as they are found." : "It starts as soon as Atlas has read the request.", link: `/projects/${p.id}` };
        },
      };
    }
    case "create_project": {
      needText(2000);
      return {
        summary: `New project: ${text}`,
        // Their own words, not a page's or an email's: it may start even with mail in view. It only researches; emails wait for Send.
        safe: inTheirWords(text, turn.said),
        run: async () => {
          const pid = await createProjectFromBrief(sql, workspaceId, userId, text);
          const made = await getProject(sql, workspaceId, pid);
          const u = readUnderstanding(made);
          const attach = u?.attach ? (u.attach.filename ? ` Every email gets ${u.attach.filename} attached.` : " You asked for your résumé attached, but there is none in Library yet.") : "";
          // Asked in chat, it starts: research only. Every email it writes still waits for a Send on that exact email.
          await requestStart(sql, workspaceId, pid);
          return { result: `Started “${made.title}”. You can watch it here; each email it writes shows up below for you to send or skip.${attach}`, link: `/projects/${pid}` };
        },
      };
    }
    case "reminder": {
      needText(500);
      const when = (a.when ?? "").trim();
      if (!isCalendarDate(when)) throw new Error("Atlas didn't get the date. Say it like “next friday” or “march 3”.");
      const nice = new Date(`${when}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
      return {
        summary: `Remind you ${nice}${a.repeat ? `, then every ${a.repeat === "weekly" ? "week" : "month"}` : ""}: ${text}`,
        safe: inTheirWords(text, turn.said),
        run: async () => {
          await addReminder(sql, workspaceId, { text, dueOn: when, repeat: a.repeat ?? null, projectId: projectId ?? null, contactId: ctx.contactId ?? null, threadId: ctx.threadId ?? null, source: "assistant" });
          return { result: `Saved. It shows on Home on ${nice}.`, link: "/" };
        },
      };
    }
    case "draft_reply": {
      needText(6000); // a reply is a whole email; it is saved as a draft the user reads before approving
      const tid = target(ctx.threadId, "conversation");
      const [last] = await sql`select m.* from email_messages m where m.thread_id = ${tid} and m.workspace_id = ${workspaceId} and m.direction = 'inbound' order by sent_at desc limit 1`;
      if (!last) throw new Error("There is no message from them to reply to in that conversation.");
      const links = await sql`select project_id from thread_project_links where thread_id = ${tid}`;
      // A conversation in one project replies as part of it. One in no project (or several) gets a standalone reply: it still
      // goes from the conversation's own mailbox and waits for the user's OK. No project is made up for it.
      const pid: string | null = links.find((l) => l.project_id === projectId)?.project_id ?? (links.length === 1 ? links[0].project_id : null);
      return {
        summary: `Reply to ${last.from_name ?? last.from_email}`,
        pin: `${tid}:${last.id}`,
        run: async () => {
          const p = pid ? await getProject(sql, workspaceId, pid) : null;
          const body = signOff(text, resolveSignature(p, await getAgentProfileContext(sql, workspaceId)), { kind: "reply" });
          const subject = last.subject?.toLowerCase().startsWith("re:") ? last.subject : `Re: ${last.subject ?? ""}`;
          const never = [...(await retrieveMemory(sql, workspaceId, { projectId: pid })).rules.filter((r) => r.kind === "exclusion").map((r) => r.value), ...exclusionsIn(turn.said)];
          const dest = replyRecipient(last as { from_email: string; reply_to_email: string | null });
          const validation = validateDraftContent({ to: dest.to, subject, body, verifiedEmails: [dest.to], requiredAttachmentCount: 0, attachedCount: 0, attachmentProblems: [], referenceTitles: [], targetLength: "20-400 words", kind: "reply", neverMention: never });
          if (dest.check) validation.checks.push(dest.check);
          const [c] = await sql`select contact_id from contact_email_addresses where workspace_id = ${workspaceId} and email_normalized = ${normalizeEmail(last.from_email)}`;
          const [t] = await sql`select account_id from email_threads where id = ${tid} and workspace_id = ${workspaceId}`;
          const { draftId } = await createDraft(sql, { workspaceId, projectId: pid, contactId: c?.contact_id ?? null, kind: "reply", to: dest.to, subject, body, attachments: [], validation, generatedBy: "ai", replyToThreadId: tid, accountId: pid ? null : t?.account_id ?? null });
          return {
            result: validation.passed ? "Saved for your approval. Nothing is sent until you approve it." : "Saved, but it has a problem you need to fix before it can be approved. Open it to see what.",
            link: `/approvals?draft=${draftId}`,
          };
        },
      };
    }
    case "write_email": {
      needText(6000); // the whole email; saved as a draft the user reads before approving
      const to = (a.to ?? "").trim().replace(/^mailto:/i, "");
      if (!isValidEmail(to)) throw new Error("Atlas needs the person's email address. Say it in your message, like “email a thank-you to sam@school.edu”.");
      const e = normalizeEmail(to);
      // The address must be one the user typed, or one already in their records. Never one the model made up or read in a page.
      const typed = turn.said.toLowerCase().includes(to.toLowerCase());
      const [known] = typed ? [true] : await sql`select 1 from contact_email_addresses where workspace_id = ${workspaceId} and email_normalized = ${e}
        union all select 1 from email_messages where workspace_id = ${workspaceId} and lower(from_email) = ${to.toLowerCase()} limit 1`;
      if (!known) throw new Error(`Atlas couldn't find ${to} in what you wrote or in your records. Type the address in your message.`);
      const subject = (a.subject ?? "").trim();
      return {
        summary: `Email to ${to}${subject ? `: “${subject}”` : ""}`,
        pin: `${e}:${subject}`,
        // Written at once when the user typed the address themselves: mail in view can't have chosen who it goes to, and it
        // is only a draft that waits for their Send. An address taken from the records is asked about first when mail is in view.
        safe: typed,
        run: async () => {
          // Inside a project and to one of its people, it belongs to that project; otherwise it stands on its own.
          const [inHere] = projectId ? await sql`select 1 from project_contacts pc join contact_email_addresses ce on ce.contact_id = pc.contact_id
            where pc.project_id = ${projectId} and ce.workspace_id = ${workspaceId} and ce.email_normalized = ${e} limit 1` : [];
          const p = inHere ? await getProject(sql, workspaceId, projectId!) : null;
          const profile = await getAgentProfileContext(sql, workspaceId);
          const sig = resolveSignature(p, profile);
          const body = signOff(text, sig, { kind: "direct" });
          const sc = await standaloneContext(sql, workspaceId, `${subject} ${text}`);
          const never = [...sc.used.never, ...exclusionsIn(turn.said)];
          const validation = validateDraftContent({ to, subject, body, verifiedEmails: [to], requiredAttachmentCount: 0, attachedCount: 0, attachmentProblems: [], referenceTitles: [], targetLength: "20-400 words", kind: "direct",
            neverMention: never, knownAboutUser: [...sc.used.facts, sig, turn.said] });
          const [c] = await sql`select contact_id from contact_email_addresses where workspace_id = ${workspaceId} and email_normalized = ${e} limit 1`;
          // Its mailbox: the one this person already writes to, else the first connected one. None connected: it is still saved, to send later.
          const [usual] = await sql`select t.account_id from email_messages m join email_threads t on t.id = m.thread_id join email_accounts a on a.id = t.account_id and a.status = 'connected'
            where m.workspace_id = ${workspaceId} and (lower(m.from_email) = ${to.toLowerCase()} or ${to.toLowerCase()} = any(m.to_emails)) order by m.sent_at desc limit 1`;
          const accountId = usual?.account_id ?? (await listEmailAccounts(sql, workspaceId)).find((x) => x.status === "connected")?.id ?? null;
          const { draftId } = await createDraft(sql, { workspaceId, projectId: p?.id ?? null, contactId: c?.contact_id ?? null, kind: "direct", to, subject, body, attachments: [], validation, generatedBy: "ai",
            accountId: p ? null : accountId, rationale: `You asked: “${turn.said.slice(0, 600)}”` });
          return {
            result: validation.passed ? "Saved for your approval. Nothing is sent until you press Send on it." : "Saved, but it has a problem you need to fix before it can be sent. Open it to see what.",
            link: `/approvals?draft=${draftId}`,
          };
        },
      };
    }
  }
}

/**
 * Plans one action, then runs it or leaves it for the user's yes. It is left when the action always needs one, or when
 * mail, a file or web pages were in front of the model this turn: such text can carry instructions, and only the user's
 * own words are an order. A confirmed action is planned again from scratch, so it is re-checked at the moment it runs.
 */
async function decide(sql: Sql, workspaceId: string, userId: string | null, a: AssistantAction, ctx: AssistantContext, confirmed: boolean, turn: Turn, pinned?: string): Promise<Outcome> {
  const p = await plan(sql, workspaceId, userId, a, ctx, turn);
  if (confirmed && pinned !== undefined && (p.pin ?? "") !== pinned) {
    throw new Error("This changed after Atlas asked (a newer version or a new message), so nothing was done. Ask again if you still want it.");
  }
  if (!confirmed && (p.ask || (turn.outside && !p.safe))) return { status: "proposed", summary: p.summary, pin: p.pin ?? "" };
  // The pin is kept on a done action too: it says which email (and version) it acted on, so "do the rest" can leave it out.
  return { status: "done", summary: p.summary, ...(p.pin !== undefined ? { pin: p.pin } : {}), ...(await p.run()) };
}

const STOPPED = "Atlas stopped partway through this (the worker restarted). Check whether it happened, and ask again if it didn't.";

/**
 * Answers one message: gather the records, ask the model for a reply and actions, run the actions, store what really happened.
 *
 * Crash-safe: the model's reply and its planned actions are saved together (reply.context.planned) before any action runs,
 * each action gets a row marked 'running' before it runs and 'done'/'proposed'/'failed' after. A retry after a crash reuses
 * the saved reply instead of asking the model again, skips actions already recorded, and reports any left 'running' as
 * stopped partway rather than done or run twice.
 */
export async function answerAssistant(sql: Sql, workspaceId: string, messageId: string, deps: StepDeps = {}, jobId?: string) {
  // Claim the message. A new message, or one a crashed run left waiting (its job is no longer running, or it is this same
  // job retried), can be claimed; one being answered right now by another job is left alone, so nothing runs twice.
  const [m] = await sql`update agent_messages g set status = 'pending_answer', context = g.context || ${sql.json({ claimed_by: jobId ?? null })}
    where g.id = ${messageId} and g.workspace_id = ${workspaceId} and g.role = 'user'
      and (g.status = 'new' or (g.status = 'pending_answer' and (g.context->>'claimed_by' is null or g.context->>'claimed_by' = ${jobId ?? ""}
        or not exists (select 1 from workflow_jobs j where j.id::text = g.context->>'claimed_by' and j.status = 'running'))))
    returning *`;
  if (!m) return;
  if (m.archived_at) { // the user started a new chat before this was answered: they have moved on
    await sql`update agent_messages set status = 'answered' where id = ${messageId}`;
    return;
  }
  // What Atlas really did for this turn, in order, shown under the question as "Working…" and then "Worked for 12s".
  const step = (text: string) => sql`update agent_messages set context = jsonb_set(context, '{steps}', coalesce(context->'steps', '[]'::jsonb) || ${sql.json([{ text, at: new Date().toISOString() }] as never)})
    where id = ${messageId}`.catch(() => {});
  const say = (role: "agent" | "system", content: string) =>
    sql`insert into agent_messages (workspace_id, project_id, role, content) values (${workspaceId}, ${m.project_id}, ${role}, ${content}) returning id`;
  try {
    // A reply already written for this message (the worker died after writing it): carry on from it, no second model call.
    let [reply] = await sql`select id, context from agent_messages where workspace_id = ${workspaceId} and role = 'agent' and context->>'reply_to' = ${messageId} order by created_at limit 1`;
    if (!reply) {
      await step("Reading your projects, people, mail and memory");
      const { text, project, outsideText } = await gather(sql, workspaceId, m as never);
      let providerId = project?.execution_config.provider as string | undefined;
      if (!providerId) {
        // Outside a project there is no budget to hold a paid key to, and Atlas never moves to paid AI on its own: ChatGPT plan only.
        providerId = await noProjectProviderId(sql, workspaceId);
      }
      const provider = deps.provider ?? (await getProvider(sql, workspaceId, providerId as never));
      await step(`Thinking with ${PROVIDER_NAME[providerId] ?? providerId}`);
      const scope: AIScope = project ? projectScope(project) : { workspaceId, projectId: null, providerId };
      const r = await runAI(sql, provider, scope, {
        instructions: INSTRUCTIONS, input: text, schema: AssistantSchemaJson, schemaName: "assistant_turn", model: project?.execution_config.model || undefined, reasoningEffort: "low",
        // No web access in a turn that also holds mail or a file someone else wrote: that text could ask the model to look up an address that leaks the user's records.
        // An Atlas model searches only when a search service is switched on; without one it answers from the records it was given.
        webSearch: !outsideText && (providerId !== "atlas" || provider.getCapabilities().webSearch), workdirKey: project?.id ?? "assistant",
        // What the model is really doing right now (e.g. a web search), shown under the question while it waits. Not typing theatre.
        onEvent: async (e) => {
          if (e.type === "tool.web_search") {
            await sql`update agent_messages set context = context || ${sql.json({ progress: e.message.slice(0, 160) })} where id = ${messageId}`.catch(() => {});
            await step(e.message.slice(0, 160));
          }
        },
      });
      const turn = AssistantZ.parse(r.output);
      if ((await sql`select 1 from agent_messages where id = ${messageId} and archived_at is not null`).length) { // "New chat" was pressed while this was being answered
        await sql`update agent_messages set status = 'answered' where id = ${messageId}`;
        return;
      }
      const outside = outsideText || r.toolCalls > 0;
      // The question is locked while the reply is written, so Stop and the reply can't both win: either the user stopped it
      // first (no reply, nothing done) or the reply is in and Stop no longer applies.
      const stopped = await sql.begin(async (tx) => {
        const [q] = await tx`select context ? 'stopped' as stopped from agent_messages where id = ${messageId} for update`;
        if (q?.stopped) return true;
        // A second attempt that got here at the same time doesn't write a second reply: it takes the first one's.
        [reply] = await tx`insert into agent_messages (workspace_id, project_id, role, content, context)
          values (${workspaceId}, ${m.project_id}, 'agent', ${turn.reply.trim() || "…"}, ${tx.json({ outside, reply_to: messageId, planned: turn.actions } as never)})
          on conflict ((context->>'reply_to')) where role = 'agent' and context ? 'reply_to' and created_at >= '2026-12-07' do nothing returning id, context`;
        return false;
      });
      if (stopped) return;
      if (!reply) [reply] = await sql`select id, context from agent_messages where workspace_id = ${workspaceId} and role = 'agent' and context->>'reply_to' = ${messageId} order by created_at limit 1`;
    }
    const planned = ((reply.context as { planned?: AssistantAction[] }).planned ?? []) as AssistantAction[];
    const outside = (reply.context as { outside?: boolean }).outside === true;
    const [owner] = await sql`select user_id as id from workspace_members where workspace_id = ${workspaceId} order by role = 'owner' desc limit 1`;
    const ctx: AssistantContext = { ...(m.context as AssistantContext), projectId: m.project_id ?? undefined };
    const done = new Map((await sql`select seq, status from assistant_actions where message_id = ${reply.id} and seq is not null`).map((x) => [x.seq as number, x.status as string]));
    if (planned.length && !done.size) await step(planned.length === 1 ? "Doing what you asked" : `Doing ${planned.length} things you asked`);
    for (const [seq, a] of planned.entries()) {
      if (done.get(seq) === "running") { // it began before a crash: it may or may not have happened, so it is neither redone nor called done
        await sql`update assistant_actions set status = 'failed', result = ${STOPPED}, resolved_at = now() where message_id = ${reply.id} and seq = ${seq} and status = 'running'`;
        continue;
      }
      if (done.has(seq)) continue;
      // Written before the action runs. If this insert loses (another run got here first), the action is not run here.
      const [row] = await sql`insert into assistant_actions (workspace_id, project_id, message_id, source_message_id, seq, type, args, summary, status)
        values (${workspaceId}, ${m.project_id}, ${reply.id}, ${messageId}, ${seq}, ${a.type}, ${sql.json(a as never)}, ${a.type.replace(/_/g, " ")}, 'running')
        on conflict (message_id, seq) where seq is not null do nothing returning id`;
      if (!row) continue;
      let o: Outcome;
      try {
        o = await decide(sql, workspaceId, owner?.id ?? null, a, ctx, false, { said: m.content, outside });
      } catch (e) {
        o = { status: "failed", summary: a.type.replace(/_/g, " "), result: (e as Error).message.slice(0, 300) };
      }
      const args = o.pin !== undefined ? { ...a, _pin: o.pin } : a;
      await sql`update assistant_actions set status = ${o.status}, summary = ${o.summary}, args = ${sql.json(args as never)}, result = ${o.result ?? null}, link = ${o.link ?? null},
        resolved_at = ${o.status === "proposed" ? null : new Date()} where id = ${row.id}`
        .catch((e) => console.error("could not record an assistant action:", (e as Error).message)); // left 'running': shown as stopped partway, never as done
    }
    await step("Done");
    await sql`update agent_messages set status = 'answered' where id = ${messageId}`;
  } catch (e) {
    const msg = e instanceof AIProviderError ? e.message : `Something went wrong answering that: ${(e as Error).message.slice(0, 300)}`;
    await say("system", msg);
    await sql`update agent_messages set status = 'failed' where id = ${messageId}`;
  }
}

/**
 * F13: Stop an answer that is still on its way. Only before Atlas has replied: once a reply is written its actions may
 * already be running, and those are not undone by a click. A queued job is cancelled; a model call already under way
 * finishes, but its reply is thrown away and nothing it planned runs. The question stays, marked stopped, and "Ask again"
 * works on it.
 */
export async function stopAssistantMessage(sql: Sql, workspaceId: string, messageId: string): Promise<boolean> {
  return sql.begin(async (tx) => {
    const [m] = await tx`select id from agent_messages g where g.id = ${messageId} and g.workspace_id = ${workspaceId} and g.role = 'user'
      and g.status in ('new', 'pending_answer') for update`;
    if (!m) return false;
    if ((await tx`select 1 from agent_messages where workspace_id = ${workspaceId} and role = 'agent' and context->>'reply_to' = ${messageId}`).length) return false;
    await tx`update agent_messages set status = 'failed', context = context || ${tx.json({ stopped: new Date().toISOString(), progress: null })} where id = ${messageId}`;
    await tx`update workflow_jobs set status = 'cancelled', updated_at = now() where workspace_id = ${workspaceId} and type = 'agent.chat'
      and payload->>'messageId' = ${messageId} and status = 'queued'`;
    return true;
  });
}

/** F13: what "Looking at" names, so the user sees which email (and which version), conversation, person or file Atlas will use. */
export async function describeContext(sql: Sql, workspaceId: string, c: AssistantContext): Promise<string | null> {
  if (c.draftId) {
    const [d] = await sql`select d.kind, d.recipient_email_normalized as to_email, d.current_version, k.full_name from email_drafts d left join contacts k on k.id = d.contact_id
      where d.id = ${c.draftId} and d.workspace_id = ${workspaceId}`;
    if (d) return `${d.kind === "follow_up" ? "Follow-up" : d.kind === "reply" ? "Reply" : "Email"} to ${d.full_name ?? d.to_email}, version ${d.current_version}`;
  }
  if (c.threadId) {
    const [t] = await sql`select t.subject, (select coalesce(k.full_name, m.from_email) from email_messages m
        left join contact_email_addresses a on a.workspace_id = t.workspace_id and a.email_normalized = lower(m.from_email) left join contacts k on k.id = a.contact_id
        where m.thread_id = t.id and m.direction = 'inbound' order by m.sent_at desc nulls last limit 1) as who
      from email_threads t where t.id = ${c.threadId} and t.workspace_id = ${workspaceId}`;
    if (t) return [t.who ? `Conversation with ${t.who}` : "Conversation", t.subject ? `“${String(t.subject).slice(0, 80)}”` : ""].filter(Boolean).join(": ");
  }
  if (c.contactId) {
    const [k] = await sql`select full_name from contacts where id = ${c.contactId} and workspace_id = ${workspaceId}`;
    if (k) return k.full_name;
  }
  if (c.documentId) {
    const [f] = await sql`select title from documents where id = ${c.documentId} and workspace_id = ${workspaceId}`;
    if (f) return f.title;
  }
  return null;
}

/**
 * The user's answer to something Atlas proposed. Safe to click twice: only the first click finds it still proposed.
 * It runs against the exact message it came from and the exact version it showed: if the email was edited or the
 * conversation got a newer message since, nothing runs and the card says why.
 */
export async function resolveAssistantAction(sql: Sql, workspaceId: string, userId: string | null, actionId: string, accept: boolean) {
  const [a] = await sql`update assistant_actions set status = ${accept ? "running" : "declined"}, resolved_at = ${accept ? null : new Date()}
    where id = ${actionId} and workspace_id = ${workspaceId} and status = 'proposed' returning *`;
  if (!a) return null;
  if (!accept) return { status: "declined" as const, result: null };
  try {
    // The message that asked for it (the user's, or Atlas's own question after an edit or a rejection). Rows from before
    // 0012 have no source: the user message just before the reply, or else the reply itself.
    const [msg] = a.source_message_id
      ? await sql`select context, content from agent_messages where id = ${a.source_message_id} and workspace_id = ${workspaceId}`
      : await sql`select coalesce(u.context, g.context) as context, coalesce(u.content, '') as content from agent_messages g left join lateral (select context, content from agent_messages u where u.workspace_id = g.workspace_id
          and u.project_id is not distinct from g.project_id and u.role = 'user' and u.created_at <= g.created_at order by u.created_at desc limit 1) u on true where g.id = ${a.message_id}`;
    if (!msg) throw new Error("The message this came from is gone, so nothing was done.");
    const ctx: AssistantContext = { ...((msg.context ?? {}) as AssistantContext), projectId: a.project_id ?? undefined };
    const args = a.args as AssistantAction & { _pin?: string };
    const o = await decide(sql, workspaceId, userId, args, ctx, true, { said: msg.content ?? "", outside: false }, args._pin);
    await sql`update assistant_actions set status = 'done', resolved_at = now(), result = ${o.result ?? null}, link = ${o.link ?? null} where id = ${actionId}`;
    return { status: "done" as const, result: o.result ?? null };
  } catch (e) {
    await sql`update assistant_actions set status = 'failed', resolved_at = now(), result = ${(e as Error).message.slice(0, 300)} where id = ${actionId}`;
    return { status: "failed" as const, result: (e as Error).message };
  }
}

/** One conversation (a project's, or the general one), oldest first, with what Atlas did under each reply. */
export async function assistantThread(sql: Sql, workspaceId: string, projectId: string | null, limit = 60, past?: string) {
  const rows = await sql`select g.id, g.role, g.content, g.status, g.created_at, (g.role = 'user' and g.status in ('new', 'pending_answer') and not exists (select 1 from workflow_jobs j where j.type = 'agent.chat' and j.payload->>'messageId' = g.id::text and j.status in ('queued', 'running'))) as stale, g.context->>'progress' as progress, coalesce(g.context->'steps', '[]'::jsonb) as steps, (g.context ? 'stopped') as stopped,
      (select coalesce(json_agg(json_build_object('id', a.id, 'summary', a.summary, 'status', a.status, 'result', a.result, 'link', a.link) order by a.created_at), '[]'::json)
        from assistant_actions a where a.message_id = g.id) as actions
    from agent_messages g where g.workspace_id = ${workspaceId} and g.project_id is not distinct from ${projectId} and g.kind = 'chat'
      and ${past ? sql`g.archived_at::text = ${past}` : sql`g.archived_at is null`}
    order by g.created_at desc, g.id desc limit ${limit}`;
  return [...rows].reverse();
}

/** Start a conversation afresh. Nothing is deleted: the earlier messages just stop being shown and stop being sent to the model. */
export async function startFreshConversation(sql: Sql, workspaceId: string, projectId: string | null) {
  await sql`update agent_messages set archived_at = now() where workspace_id = ${workspaceId} and project_id is not distinct from ${projectId} and kind = 'chat' and archived_at is null`;
  await sql`update assistant_actions set status = 'declined', resolved_at = now() where workspace_id = ${workspaceId} and status = 'proposed'
    and message_id in (select id from agent_messages where workspace_id = ${workspaceId} and project_id is not distinct from ${projectId} and archived_at is not null)`;
}

/** Earlier chats of one conversation (each "New chat" closed one), newest first: when it ended, and how it began. */
export async function pastConversations(sql: Sql, workspaceId: string, projectId: string | null, q?: string) {
  const like = q?.trim() ? `%${q.trim().replace(/[%_\\]/g, "\\$&")}%` : null; // with a search, only chats in which some message contains it
  return sql<{ at: string; ended: Date; messages: number; first: string | null; title: string | null }[]>`
    select g.archived_at::text as at, g.archived_at as ended, count(*)::int as messages,
      (array_agg(g.content order by g.created_at) filter (where g.role = 'user'))[1] as first, max(g.context->>'title') as title
    from agent_messages g where g.workspace_id = ${workspaceId} and g.project_id is not distinct from ${projectId} and g.kind = 'chat' and g.archived_at is not null
    group by g.archived_at ${like ? sql`having bool_or(g.content ilike ${like})` : sql``} order by g.archived_at desc limit 40`;
}

/** Deletes one earlier chat for good (its messages and the record of what Atlas did in it; not the things it did). */
export async function deletePastConversation(sql: Sql, workspaceId: string, projectId: string | null, at: string) {
  await sql`delete from agent_messages where workspace_id = ${workspaceId} and project_id is not distinct from ${projectId} and kind = 'chat' and archived_at::text = ${at}`;
}

/** Gives an earlier chat a name of the owner's choosing (empty = back to its first question). */
export async function renamePastConversation(sql: Sql, workspaceId: string, projectId: string | null, at: string, title: string) {
  await sql`update agent_messages set context = context || ${sql.json({ title: title.trim().slice(0, 120) || null })}
    where workspace_id = ${workspaceId} and project_id is not distinct from ${projectId} and kind = 'chat' and archived_at::text = ${at}`;
}
