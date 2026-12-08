import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "../src/db/client";
import { createOwner } from "../src/domain/auth";
import { linkProjectContact, upsertContact, warmPaths } from "../src/domain/contacts";
import { remember } from "../src/domain/memory";
import { addFact } from "../src/domain/profile";
import { createProject } from "../src/domain/projects";
import { replyInsight } from "../src/domain/stats";
import { connectSimulatedAccount } from "../src/email/accounts";
import { SAID_NO, SAID_YES, storeMessage } from "../src/email/sync";
import { SimulatedProvider } from "../src/ai/simulated";
import { answerAssistant, postAssistantMessage } from "../src/workflow/assistant";
import { getBrief, prepareBrief } from "../src/workflow/brief";
import { handleJob } from "../src/workflow/handlers";
import { draftIntro } from "../src/workflow/intro";
import { claimJob, completeJob } from "../src/workflow/queue";
import { freshDb } from "./helpers";

let sql: Sql;
let ws: string;
let project: string;
let account: string;
const ME = "me@simulated.test";
const people: Record<string, string> = {};

let n = 0;
/** One stored email, written straight to the tables (no provider). */
async function mail(direction: "inbound" | "outbound", from: string, to: string[], thread: string, extra: { cc?: string[]; classification?: string } = {}) {
  const [t] = await sql`insert into email_threads (workspace_id, account_id, provider_thread_id, subject) values (${ws}, ${account}, ${thread}, 'Hello')
    on conflict (account_id, provider_thread_id) do update set subject = excluded.subject returning id`;
  await sql`insert into email_messages (workspace_id, account_id, thread_id, provider_message_id, direction, from_email, to_emails, cc_emails, subject, body_text, sent_at, classification)
    values (${ws}, ${account}, ${t.id}, ${`m${++n}`}, ${direction}, ${from}, ${to}, ${extra.cc ?? []}, 'Hello', 'Good to hear from you.', now() - ${`${n} hours`}::interval, ${extra.classification ?? null})`;
  return t.id as string;
}
async function drain(types: Parameters<typeof claimJob>[3]) {
  for (let i = 0; i < 20; i++) {
    const j = await claimJob(sql, "t", 60, types);
    if (!j) break;
    await handleJob(sql, j, { provider: new SimulatedProvider() });
    await completeJob(sql, j.id, "t");
  }
}

beforeAll(async () => {
  sql = await freshDb();
  ({ workspaceId: ws } = await createOwner(sql, { email: "owner@example.com", password: "correct horse battery", name: "Test Student" }));
  await addFact(sql, ws, { section: "projects", label: "Optimizer benchmark", value: "Benchmarked optimizers on small transformer models" });
  account = await connectSimulatedAccount(sql, ws, ME);
  project = await createProject(sql, ws, null, {
    title: "Labs", objective: "Join an ML lab", master_prompt: "Find professors.", email_config: { account_id: account } as never,
    execution_config: { provider: "simulated", mode: "research_and_drafts" } as never,
  });
  const add = async (key: string, fullName: string, email: string, organization: string | null) => (people[key] = (await upsertContact(sql, ws, { fullName, email, organization, emailVerified: true })).contactId);
  await add("ada", "Ada Lovelace", "ada@cs.stanford.edu", "Stanford University");
  await add("dana", "Dana Lee", "dana@stanford.edu", null); // same place, by address
  await add("tia", "Tia Moss", "tia@other.org", null); // was on a thread with Ada
  await add("omar", "Omar Reyes", "omar@stanford.edu", null); // only written to, never wrote back
  await add("gil", "Gil Park", "gil@gmail.com", null); // free mail: says nothing about where someone works
  await linkProjectContact(sql, project, people.ada, { status: "qualified", alignment: "Works on training optimization" });
  await sql`insert into research_items (workspace_id, project_id, contact_id, kind, title, url, summary, verification_status)
    values (${ws}, ${project}, ${people.ada}, 'publication', 'Fast Optimizers', 'https://example.org/fast', 'A paper on optimizers.', 'verified')`;

  await mail("outbound", ME, ["dana@stanford.edu"], "d1");
  await mail("inbound", "dana@stanford.edu", [ME], "d1");
  await mail("outbound", ME, ["dana@stanford.edu"], "d2");
  await mail("outbound", ME, ["tia@other.org", "ada@cs.stanford.edu"], "t1");
  await mail("inbound", "tia@other.org", [ME], "t1", { cc: ["ada@cs.stanford.edu"] });
  await mail("outbound", ME, ["omar@stanford.edu"], "o1");
  await mail("outbound", ME, ["gil@gmail.com"], "g1");
  await mail("inbound", "gil@gmail.com", [ME], "g1");
});
afterAll(async () => sql?.end());

describe("someone you know", () => {
  it("finds people the owner has written with both ways who are linked to the person", async () => {
    const paths = await warmPaths(sql, ws, people.ada);
    expect(paths.map((p) => [p.name, p.why])).toEqual([["Dana Lee", "same_place"], ["Tia Moss", "same_thread"]]);
    expect(paths[0].messages).toBe(3);
    const [other] = await sql`insert into workspaces (name) values ('other') returning id`;
    expect(await warmPaths(sql, other.id, people.ada)).toEqual([]); // another workspace sees nothing
  });

  it("writes the intro ask as an email that waits for approval, once", async () => {
    const id = await draftIntro(sql, ws, project, people.ada, people.dana, { provider: new SimulatedProvider() });
    const [d] = await sql`select d.kind, d.status, d.contact_id, v.to_email, v.body_text from email_drafts d join draft_versions v on v.draft_id = d.id where d.id = ${id}`;
    expect([d.kind, d.status, d.contact_id, d.to_email]).toEqual(["intro", "pending_approval", people.dana, "dana@stanford.edu"]);
    expect(d.body_text).toContain("Ada Lovelace");
    expect(await draftIntro(sql, ws, project, people.ada, people.dana, { provider: new SimulatedProvider() })).toBe(id); // no second one
    expect((await sql`select 1 from outbox_jobs`).length).toBe(0); // nothing is sent
    const [pc] = await sql`select next_action from project_contacts where project_id = ${project} and contact_id = ${people.ada}`;
    expect(pc.next_action).toBe("Intro ask to Dana Lee written (goes out when approved)"); // not "asked" before it is sent
    await sql`update email_drafts set status = 'sent' where id = ${id}`;
    expect(await draftIntro(sql, ws, project, people.ada, people.dana, { provider: new SimulatedProvider() })).toBe(id); // already sent: still no second one
  });

  it("refuses someone the owner doesn't really know", async () => {
    await expect(draftIntro(sql, ws, project, people.ada, people.omar, { provider: new SimulatedProvider() })).rejects.toThrow(/no longer sees a link/);
  });

  it("Ask Atlas asks who to go through when there is more than one", async () => {
    const id = await postAssistantMessage(sql, ws, "ask for an intro", { projectId: project, contactId: people.ada });
    await answerAssistant(sql, ws, id);
    const [a] = await sql`select type, status, result from assistant_actions where message_id in (select id from agent_messages where workspace_id = ${ws}) order by created_at desc limit 1`;
    expect([a.type, a.status, a.result]).toEqual(["ask_for_intro", "failed", "Atlas wasn't sure who to ask. Say their name."]);
  });
});

describe("what gets answers", () => {
  let k = 0;
  async function sent(words: number, answered: false | "yes" | "auto") {
    const to = `r${++k}@uni.example`;
    const [d] = await sql`insert into email_drafts (workspace_id, project_id, kind, status, recipient_email_normalized) values (${ws}, ${project}, 'initial', 'sent', ${to}) returning id`;
    await sql`insert into draft_versions (draft_id, version, to_email, subject, body_text, content_hash, validation, generated_by)
      values (${d.id}, 1, ${to}, 'Research question', ${Array.from({ length: words }, () => "word").join(" ")}, ${`h${k}`}, ${sql.json({ passed: true, checks: [] })}, 'ai')`;
    await sql`insert into sent_messages (workspace_id, project_id, draft_id, email_account_id, to_email_normalized, subject, provider_message_id, provider_thread_id, source, sent_at)
      values (${ws}, ${project}, ${d.id}, ${account}, ${to}, 'Research question', ${`s${k}`}, ${`rt${k}`}, 'atlas', now() - interval '10 days')`;
    if (answered) await mail("inbound", to, [ME], `rt${k}`, { classification: answered === "auto" ? "automatic_response" : "positive_response" });
  }

  it("says nothing until the numbers really show something", async () => {
    for (let i = 0; i < 4; i++) await sent(80, "yes");
    for (let i = 0; i < 4; i++) await sent(200, false);
    expect(await replyInsight(sql, ws)).toBeNull(); // 8 sent: too few
  });

  it("shows the one clear pattern with plain counts; an auto-reply is not an answer", async () => {
    await sent(90, false);
    await sent(95, false);
    await sent(210, "auto");
    await sent(220, "yes");
    const r = await replyInsight(sql, ws);
    expect(r?.key).toBe("short");
    expect(r?.a).toEqual({ label: "Under 120 words", answered: 4, sent: 6 });
    expect(r?.b).toEqual({ label: "Longer", answered: 1, sent: 6 });
    expect(r?.title).toBe("So far, your shorter emails got more answers."); // what went together, not a cause
    expect(r?.caveat).toMatch(/Only 12 emails.*may be chance/);
  });

  it("is not shown again once the owner took it (or waved it off)", async () => {
    const r = await replyInsight(sql, ws);
    await remember(sql, ws, { kind: "preference", text: r!.rule });
    expect(await replyInsight(sql, ws)).toBeNull();
  });
});

describe("a brief when they say yes", () => {
  const msg = (id: string, thread: string, from: string, body: string) => ({
    id, threadId: thread, from, to: [ME], cc: [], subject: "Re: Research question", snippet: body.slice(0, 40), bodyText: body,
    date: new Date(), labels: [], isDraft: false, isUnread: true, attachments: [],
  });

  it("gets one ready when a reply says yes, with links only from Atlas's own records", async () => {
    await storeMessage(sql, ws, account, ME, msg("yes-1", "brief-1", "ada@cs.stanford.edu", "Happy to help. Let's set up a call next week."));
    const [t] = await sql`select id from email_threads where provider_thread_id = 'brief-1'`;
    expect((await sql`select 1 from workflow_jobs where idempotency_key = ${`brief:${t.id}`}`).length).toBe(1);
    await storeMessage(sql, ws, account, ME, msg("yes-2", "brief-1", "ada@cs.stanford.edu", "Also, Tuesday works.")); // same conversation: still one
    expect((await sql`select 1 from workflow_jobs where type = 'brief.prepare'`).length).toBe(1);
    await drain(["brief.prepare"]);
    const b = await getBrief(sql, ws, t.id);
    expect(b?.questions).toHaveLength(3);
    expect(b?.sources).toEqual([{ title: "Fast Optimizers", url: "https://example.org/fast" }]); // the made-up source number 99 is dropped
    const [note] = await sql`select title from notifications where kind = 'brief' order by created_at desc limit 1`;
    expect(note.title).toBe("Ada Lovelace said yes");
  });

  it("a later no wins: the yes leaves Home, and a rebuilt brief doesn't say yes", async () => {
    const [t] = await sql`select id from email_threads where provider_thread_id = 'brief-1'`;
    await storeMessage(sql, ws, account, ME, msg("yes-3", "brief-1", "ada@cs.stanford.edu", "Unfortunately I am not able to take anyone on after all."));
    const [note] = await sql`select read_at from notifications where kind = 'brief' and link = ${`/inbox?thread=${t.id}`} order by created_at desc limit 1`;
    expect(note.read_at).not.toBeNull();
    await prepareBrief(sql, ws, t.id, { provider: new SimulatedProvider() });
    const [again] = await sql`select title from notifications where kind = 'brief' order by created_at desc limit 1`;
    expect(again.title).toBe("Brief for Ada Lovelace");
  });

  it("a friendly reply is not a yes: no brief unless asked", async () => {
    await storeMessage(sql, ws, account, ME, msg("ok-1", "brief-3", "ada@cs.stanford.edu", "Thanks for reaching out, this sounds interesting."));
    expect((await sql`select 1 from workflow_jobs where type = 'brief.prepare'`).length).toBe(1);
  });

  it("does not make one for a no", async () => {
    await storeMessage(sql, ws, account, ME, msg("no-1", "brief-2", "tia@other.org", "Unfortunately I am not able to take anyone on."));
    expect((await sql`select 1 from workflow_jobs where type = 'brief.prepare'`).length).toBe(1);
  });

  it("a call that's called off later takes the yes off Home too; a new time brings it back", async () => {
    await storeMessage(sql, ws, account, ME, msg("c-1", "brief-4", "ada@cs.stanford.edu", "Sure, let's set up a call."));
    const [t] = await sql`select id from email_threads where provider_thread_id = 'brief-4'`;
    await sql`insert into notifications (workspace_id, kind, title, body, link) values (${ws}, 'brief', 'Ada Lovelace said yes', 'x', ${`/inbox?thread=${t.id}`})`;
    await storeMessage(sql, ws, account, ME, msg("c-2", "brief-4", "ada@cs.stanford.edu", "So sorry, I need to cancel our call. Things got busy this month."));
    const [m] = await sql`select classification from email_messages where provider_message_id = 'c-2'`;
    expect(m.classification).toBe("meeting_cancelled");
    const [note] = await sql`select read_at from notifications where kind = 'brief' and link = ${`/inbox?thread=${t.id}`}`;
    expect(note.read_at).not.toBeNull();
    const latest = async () => (await sql`select m.classification from email_messages m where m.thread_id = ${t.id} and m.direction = 'inbound'
      and m.classification in ${sql([...SAID_YES, ...SAID_NO])} order by m.sent_at desc, m.created_at desc limit 1`)[0].classification;
    expect(await latest()).toBe("meeting_cancelled"); // what Home reads: no "said yes"
    await storeMessage(sql, ws, account, ME, msg("c-3", "brief-4", "ada@cs.stanford.edu", "Could we reschedule for next week instead?"));
    expect(await latest()).toBe("meeting_invitation");
  });
});
