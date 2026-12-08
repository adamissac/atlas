import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "../src/db/client";
import { freshDb } from "./helpers";
import { createOwner } from "../src/domain/auth";
import { countContacts, likelyDuplicates, listContacts, upsertContact } from "../src/domain/contacts";
import { countDrafts, createDraft, listDrafts, type Validation } from "../src/domain/drafts";

// B20: long lists come a page at a time and say how many there are; nothing is cut off silently.
let sql: Sql;
let ws: string;
const ok: Validation = { passed: true, checks: [], validated_at: new Date().toISOString() };

beforeAll(async () => {
  sql = await freshDb();
  ({ workspaceId: ws } = await createOwner(sql, { email: "scale@example.com", password: "correct horse battery", name: "Scale" }));
  for (let i = 0; i < 130; i++) {
    await upsertContact(sql, ws, { fullName: `Person ${i} ${i % 3 === 0 ? "Okafor" : "Lindqvist"}`, organization: i % 2 ? "Fictional Institute" : `Fictional College ${i}`, email: `p${i}@fictional.test`, emailVerified: true } as never);
  }
});
afterAll(async () => sql?.end());

describe("People list", () => {
  it("gives one page and the true total for the same filter", async () => {
    expect((await listContacts(sql, ws, { limit: 100 })).length).toBe(100);
    expect(await countContacts(sql, ws)).toBe(130);
    const q = { q: "Okafor" };
    expect(await countContacts(sql, ws, q)).toBe((await listContacts(sql, ws, q)).length);
    expect(await countContacts(sql, ws, { q: "p7@fictional" })).toBe(1);
  });

  it("offers likely duplicates for merging (same last name or organization), not everyone", async () => {
    const [me] = await sql`select id from contacts where workspace_id = ${ws} and full_name = 'Person 3 Okafor'`;
    const dups = await likelyDuplicates(sql, ws, me.id);
    expect(dups.length).toBeGreaterThan(0);
    expect(dups.every((d) => /Okafor/.test(d.name) || /Fictional Institute/.test(d.name))).toBe(true);
    expect(dups.some((d) => d.id === me.id)).toBe(false);
    expect(await likelyDuplicates(sql, "00000000-0000-0000-0000-000000000000", me.id)).toEqual([]); // another workspace sees nothing
  });
});

describe("Emails to approve", () => {
  it("lists newest first without bodies, and counts the whole queue", async () => {
    const people = await sql`select c.id, a.email from contacts c join contact_email_addresses a on a.contact_id = c.id where c.workspace_id = ${ws} order by c.created_at limit 5`;
    for (const p of people) {
      await createDraft(sql, { workspaceId: ws, projectId: null, contactId: p.id, kind: "direct", to: p.email, subject: "Hello", body: "A fictional body.", attachments: [], validation: ok, generatedBy: "user" });
    }
    const list = await listDrafts(sql, ws, { status: ["pending_approval"], limit: 3 });
    expect(list.length).toBe(3);
    expect(list[0]).not.toHaveProperty("body_text");
    expect(+new Date(list[0].created_at)).toBeGreaterThanOrEqual(+new Date(list[2].created_at));
    expect(await countDrafts(sql, ws, { status: ["pending_approval"] })).toBe(5);
  });
});

describe("lookup indexes", () => {
  it("exist for the per-conversation and per-person lookups every page makes", async () => {
    const want = ["email_messages_thread_sent", "email_drafts_reply_to_thread", "email_drafts_project_contact", "thread_project_links_project", "sent_messages_draft",
      "sent_messages_thread", "sent_messages_contact", "contact_email_addresses_contact", "research_items_contact", "project_contacts_contact", "email_threads_workspace_last"];
    const have = (await sql<{ indexname: string }[]>`select indexname from pg_indexes where schemaname = 'public'`).map((r) => r.indexname);
    expect(want.filter((w) => !have.includes(w))).toEqual([]);
  });
});
