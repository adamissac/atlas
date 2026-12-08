import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "../src/db/client";
import { SimulatedProvider } from "../src/ai/simulated";
import type { ExecuteRequest } from "../src/ai/types";
import { createOwner } from "../src/domain/auth";
import { contactHistory, describeHistory, upsertContact } from "../src/domain/contacts";
import { createDraft, type Validation } from "../src/domain/drafts";
import { connectSimulatedAccount } from "../src/email/accounts";
import { answerAssistant, postAssistantMessage } from "../src/workflow/assistant";
import { freshDb } from "./helpers";

// "have i contacted him before": answered from everything on record, not only what Atlas itself sent.
let sql: Sql;
let ws: string;
let account: string;
let dana: string;
const ME = "me-history@simulated.test";
const day = (d: unknown) => (d ? new Date(d as string).toISOString().slice(0, 10) : "");
const ok: Validation = { passed: true, checks: [], validated_at: new Date().toISOString() };

beforeAll(async () => {
  sql = await freshDb();
  ({ workspaceId: ws } = await createOwner(sql, { email: "owner@example.com", password: "correct horse battery", name: "Jordan Lee" }));
  account = await connectSimulatedAccount(sql, ws, ME);
  ({ contactId: dana } = await upsertContact(sql, ws, { fullName: "Dana Reyes", organization: "Northfield University", email: "dana.reyes@example.edu" }));
  await sql`insert into contact_email_addresses (workspace_id, contact_id, email, email_normalized) values (${ws}, ${dana}, 'dreyes@lab.example.edu', 'dreyes@lab.example.edu') on conflict do nothing`;
  const [t] = await sql`insert into email_threads (workspace_id, account_id, provider_thread_id, subject) values (${ws}, ${account}, 'h-1', 'Lab question') returning id`;
  // Found in the mailbox by sync, never linked to the contact: Atlas didn't send it.
  await sql`insert into sent_messages (workspace_id, to_email_normalized, subject, source, sent_at, provider_message_id) values (${ws}, 'dana.reyes@example.edu', 'Lab question', 'historical', '2026-09-01', 'gm-1')`;
  // The same email seen by sync: counted once.
  await sql`insert into email_messages (workspace_id, account_id, thread_id, provider_message_id, direction, from_email, to_emails, subject, body_text, sent_at)
    values (${ws}, ${account}, ${t.id}, 'gm-1', 'outbound', ${ME}, array['Dana.Reyes@example.edu'], 'Lab question', 'Hi Dana…', '2026-09-01')`;
  // Another email, to her other address, only in the mailbox.
  await sql`insert into email_messages (workspace_id, account_id, thread_id, provider_message_id, direction, from_email, to_emails, subject, body_text, sent_at)
    values (${ws}, ${account}, ${t.id}, 'gm-2', 'outbound', ${ME}, array['dreyes@lab.example.edu'], 'Following up', 'Hi again', '2026-10-03')`;
  // Her reply, and an auto-reply that is not one.
  await sql`insert into email_messages (workspace_id, account_id, thread_id, provider_message_id, direction, from_email, to_emails, subject, body_text, sent_at, classification)
    values (${ws}, ${account}, ${t.id}, 'gm-3', 'inbound', 'dana.reyes@example.edu', array[${ME}], 'Re: Lab question', 'Happy to chat.', '2026-09-03', 'positive_response'),
           (${ws}, ${account}, ${t.id}, 'gm-4', 'inbound', 'dreyes@lab.example.edu', array[${ME}], 'Automatic reply', 'Away', '2026-10-03', 'automatic_response')`;
  await createDraft(sql, { workspaceId: ws, projectId: null, contactId: dana, kind: "direct", to: "dana.reyes@example.edu", subject: "One more question", body: "Hi Dana, one more thing.", attachments: [], validation: ok, generatedBy: "user", accountId: account }).catch(() => undefined);
});
afterAll(async () => sql?.end());

describe("what's on record with one person", () => {
  it("counts every email once, over all their addresses, and leaves auto-replies out", async () => {
    const h = await contactHistory(sql, ws, dana);
    expect(h.sentCount).toBe(2);
    expect(h.sent.map((s) => s.subject)).toEqual(["Following up", "Lab question"]);
    expect(day(h.firstSent)).toBe("2026-09-01");
    expect(h.receivedCount).toBe(1);
    expect(h.lastReceived).toMatchObject({ subject: "Re: Lab question", classification: "positive_response" });
    const line = describeHistory("Dana Reyes", h, day);
    expect(line).toMatch(/^You emailed Dana Reyes 2 times, first on 2026-09-01: 2026-10-03 “Following up”; 2026-09-01 “Lab question”\. They wrote to you once, last on 2026-09-03/);
  });

  it("someone never emailed says so, with the address checked", async () => {
    const { contactId } = await upsertContact(sql, ws, { fullName: "Sam Ortiz", organization: "Northfield University", email: "sam.ortiz@example.edu" });
    expect(describeHistory("Sam Ortiz", await contactHistory(sql, ws, contactId), day)).toBe("You have never emailed Sam Ortiz at sam.ortiz@example.edu. They have not written to you.");
  });

  it("Ask Atlas has it: on their page, and when they are named", async () => {
    const inputs: string[] = [];
    const provider = new SimulatedProvider();
    const run = provider.execute.bind(provider);
    provider.execute = async (req: ExecuteRequest) => { inputs.push(req.input); return run(req); };
    const onPage = await postAssistantMessage(sql, ws, "have i contacted him before", { contactId: dana });
    await answerAssistant(sql, ws, onPage, { provider });
    expect(inputs.at(-1)).toMatch(/HISTORY \(all their addresses, Atlas and the synced mailbox\): You emailed Dana Reyes 2 times/);
    const named = await postAssistantMessage(sql, ws, "have i emailed dana reyes before?");
    await answerAssistant(sql, ws, named, { provider });
    expect(inputs.at(-1)).toMatch(/person \[Dana Reyes\][^\n]*You emailed Dana Reyes 2 times/);
  });
});
