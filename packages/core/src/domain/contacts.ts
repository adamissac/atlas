import type { Db, Sql } from "../db/client";
import { emitEvent } from "./events";
import { isValidEmail, normalizeEmail, normalizeName, normalizeOrg } from "./normalize";

export async function upsertOrganization(sql: Db, workspaceId: string, name: string, website?: string | null) {
  const n = normalizeOrg(name);
  const [o] = await sql`insert into organizations (workspace_id, name, normalized_name, website)
    values (${workspaceId}, ${name}, ${n}, ${website ?? null})
    on conflict (workspace_id, normalized_name) do update set website = coalesce(organizations.website, excluded.website)
    returning id`;
  return o.id as string;
}

export interface ContactInput {
  fullName: string;
  email?: string | null;
  emailSourceUrl?: string | null;
  emailVerified?: boolean;
  organization?: string | null;
  department?: string | null;
  role?: string | null;
  profileUrl?: string | null;
  website?: string | null;
  researchInterests?: string[];
}

/**
 * Find-or-create a global contact identity. Identity resolution order:
 * 1. any known email address (incl. aliases) → existing contact
 * 2. same normalized name at the same organization → existing contact
 * Otherwise a new contact is created. Never creates a second identity for a known address.
 */
export async function upsertContact(sql: Db, workspaceId: string, c: ContactInput) {
  const orgId = c.organization ? await upsertOrganization(sql, workspaceId, c.organization) : null;
  const nn = normalizeName(c.fullName);
  let contactId: string | null = null;
  let existed = false;
  if (c.email) {
    const [e] = await sql`select coalesce(k.merged_into, k.id) as id from contact_email_addresses a join contacts k on k.id = a.contact_id
      where a.workspace_id = ${workspaceId} and a.email_normalized = ${normalizeEmail(c.email)}`;
    if (e) { contactId = e.id; existed = true; }
  }
  if (!contactId && orgId) {
    // Same name at the same organization is treated as the same person only when it doesn't conflict with a
    // different known address (two people can share a name; one person rarely has two unrelated addresses).
    const [m] = await sql`select id from contacts k where workspace_id = ${workspaceId} and normalized_name = ${nn}
      and organization_id = ${orgId} and merged_into is null
      and (${!c.email} or not exists (select 1 from contact_email_addresses a where a.contact_id = k.id))
      limit 1`;
    if (m) { contactId = m.id; existed = true; }
  }
  if (contactId) {
    await sql`update contacts set
      department = coalesce(department, ${c.department ?? null}), role = coalesce(role, ${c.role ?? null}),
      profile_url = coalesce(profile_url, ${c.profileUrl ?? null}), website = coalesce(website, ${c.website ?? null}),
      organization_id = coalesce(organization_id, ${orgId}),
      research_interests = (select array(select distinct unnest(research_interests || ${c.researchInterests ?? []}::text[]))),
      last_verified_at = case when ${!!c.emailVerified} then now() else last_verified_at end, updated_at = now()
      where id = ${contactId}`;
  } else {
    const [k] = await sql`insert into contacts (workspace_id, full_name, normalized_name, organization_id, department, role, profile_url, website, research_interests, last_verified_at)
      values (${workspaceId}, ${c.fullName}, ${nn}, ${orgId}, ${c.department ?? null}, ${c.role ?? null}, ${c.profileUrl ?? null},
        ${c.website ?? null}, ${c.researchInterests ?? []}, ${c.emailVerified ? new Date() : null}) returning id`;
    contactId = k.id;
  }
  if (c.email) {
    await sql`insert into contact_email_addresses (workspace_id, contact_id, email, email_normalized, source_url, verified)
      values (${workspaceId}, ${contactId}, ${c.email.trim()}, ${normalizeEmail(c.email)}, ${c.emailSourceUrl ?? null}, ${!!c.emailVerified})
      on conflict (workspace_id, email_normalized) do update set
        verified = contact_email_addresses.verified or excluded.verified,
        source_url = coalesce(contact_email_addresses.source_url, excluded.source_url)`;
  }
  return { contactId: contactId!, existed, organizationId: orgId };
}

export async function linkProjectContact(sql: Db, projectId: string, contactId: string, f: { status?: string; relevance?: number | null; alignment?: string | null; eligibility?: string | null; remote?: string | null; opportunityType?: "confirmed" | "speculative" | null; nextAction?: string | null }) {
  await sql`insert into project_contacts (project_id, contact_id, status, relevance_score, alignment, eligibility, remote_availability, opportunity_type, next_action)
    values (${projectId}, ${contactId}, ${f.status ?? "discovered"}, ${f.relevance ?? null}, ${f.alignment ?? null}, ${f.eligibility ?? null},
      ${f.remote ?? null}, ${f.opportunityType ?? null}, ${f.nextAction ?? null})
    on conflict (project_id, contact_id) do update set
      status = case when project_contacts.status in ('discovered') then excluded.status else project_contacts.status end,
      relevance_score = coalesce(excluded.relevance_score, project_contacts.relevance_score),
      alignment = coalesce(excluded.alignment, project_contacts.alignment),
      eligibility = coalesce(excluded.eligibility, project_contacts.eligibility),
      remote_availability = coalesce(excluded.remote_availability, project_contacts.remote_availability),
      opportunity_type = coalesce(excluded.opportunity_type, project_contacts.opportunity_type),
      next_action = coalesce(excluded.next_action, project_contacts.next_action), updated_at = now()`;
}

export async function suppressEmail(sql: Db, workspaceId: string, email: string, reason: string) {
  await sql`insert into contact_suppressions (workspace_id, email_normalized, reason) values (${workspaceId}, ${normalizeEmail(email)}, ${reason})
    on conflict (workspace_id, email_normalized) do update set reason = excluded.reason`;
  // Cancel pending follow-ups and pending drafts to this address.
  await sql`update follow_up_tasks f set status = 'cancelled', cancel_reason = 'suppressed'
    from contact_email_addresses a where a.contact_id = f.contact_id and a.email_normalized = ${normalizeEmail(email)}
    and f.workspace_id = ${workspaceId} and f.status = 'pending'`;
  await sql`update email_drafts set status = 'rejected', rejection_reason = 'Recipient suppressed', updated_at = now()
    where workspace_id = ${workspaceId} and recipient_email_normalized = ${normalizeEmail(email)} and status in ('pending_approval','approved')`;
  await emitEvent(sql, { workspaceId, type: "contact.suppressed", message: `Marked ${email} as do-not-contact`, metadata: { reason } });
}

/** Merge `fromId` into `intoId`: moves emails, project links and history; keeps an alias. */
export async function mergeContacts(sql: Sql, workspaceId: string, intoId: string, fromId: string) {
  if (intoId === fromId) throw new Error("Cannot merge a contact into itself");
  await sql.begin(async (tx) => {
    const [a] = await tx`select * from contacts where id = ${intoId} and workspace_id = ${workspaceId} for update`;
    const [b] = await tx`select * from contacts where id = ${fromId} and workspace_id = ${workspaceId} for update`;
    if (!a || !b) throw new Error("Contact not found");
    await tx`update contact_email_addresses set contact_id = ${intoId} where contact_id = ${fromId}`;
    await tx`insert into project_contacts (project_id, contact_id, status, relevance_score, alignment, notes)
      select project_id, ${intoId}, status, relevance_score, alignment, notes from project_contacts where contact_id = ${fromId}
      on conflict (project_id, contact_id) do nothing`;
    await tx`delete from project_contacts where contact_id = ${fromId}`;
    for (const t of ["research_items", "research_claims", "email_drafts", "sent_messages", "follow_up_tasks"]) {
      await tx`update ${tx(t)} set contact_id = ${intoId} where contact_id = ${fromId}`;
    }
    await tx`update contacts set aliases = (select array(select distinct unnest(aliases || ${[b.full_name, ...b.aliases]}::text[]))), updated_at = now() where id = ${intoId}`;
    await tx`update contacts set merged_into = ${intoId}, updated_at = now() where id = ${fromId}`;
    await emitEvent(tx, { workspaceId, type: "contact.merged", message: `Merged ${b.full_name} into ${a.full_name}` });
  });
}

/** The People list, newest first, one page at a time (`limit`, at most 500). `countContacts` gives the total for the same filters. */
export async function listContacts(sql: Db, workspaceId: string, opts: { projectId?: string; q?: string; limit?: number } = {}) {
  const limit = Math.min(500, Math.max(1, Math.round(opts.limit ?? 500)));
  return sql`
    select c.id, c.full_name, c.department, c.role, c.profile_url, c.research_interests, c.last_verified_at, c.created_at,
      o.name as organization,
      (select array_agg(a.email order by a.verified desc) from contact_email_addresses a where a.contact_id = c.id) as emails,
      (select bool_or(true) from contact_suppressions s join contact_email_addresses a on a.email_normalized = s.email_normalized
         where a.contact_id = c.id and s.workspace_id = c.workspace_id) as suppressed,
      (select count(*)::int from sent_messages s where s.contact_id = c.id) as sent_count,
      (select array_agg(p.title) from project_contacts pc join projects p on p.id = pc.project_id where pc.contact_id = c.id) as projects
      ${opts.projectId ? sql`, pc.status as project_status, pc.relevance_score, pc.alignment, pc.next_action` : sql``}
    from contacts c
    left join organizations o on o.id = c.organization_id
    ${opts.projectId ? sql`join project_contacts pc on pc.contact_id = c.id and pc.project_id = ${opts.projectId}` : sql``}
    where c.workspace_id = ${workspaceId} and c.merged_into is null
      ${opts.q ? sql`and (c.full_name ilike ${"%" + opts.q + "%"} or o.name ilike ${"%" + opts.q + "%"} or exists (select 1 from contact_email_addresses a where a.contact_id = c.id and a.email ilike ${"%" + opts.q + "%"}))` : sql``}
    order by c.created_at desc, c.id limit ${limit}`;
}

export async function countContacts(sql: Db, workspaceId: string, opts: { projectId?: string; q?: string } = {}) {
  const [r] = await sql<{ n: number }[]>`select count(*)::int as n from contacts c left join organizations o on o.id = c.organization_id
    ${opts.projectId ? sql`join project_contacts pc on pc.contact_id = c.id and pc.project_id = ${opts.projectId}` : sql``}
    where c.workspace_id = ${workspaceId} and c.merged_into is null
      ${opts.q ? sql`and (c.full_name ilike ${"%" + opts.q + "%"} or o.name ilike ${"%" + opts.q + "%"} or exists (select 1 from contact_email_addresses a where a.contact_id = c.id and a.email ilike ${"%" + opts.q + "%"}))` : sql``}`;
  return r.n;
}

/** People who could be the same person as this one: same last name or same organization. Offered for merging. */
export async function likelyDuplicates(sql: Db, workspaceId: string, contactId: string) {
  return sql<{ id: string; name: string }[]>`select x.id, x.full_name || coalesce(' (' || o.name || ')', '') as name
    from contacts c join contacts x on x.workspace_id = c.workspace_id and x.id <> c.id and x.merged_into is null
      and (split_part(x.normalized_name, ' ', -1) = split_part(c.normalized_name, ' ', -1) or (c.organization_id is not null and x.organization_id = c.organization_id))
    left join organizations o on o.id = x.organization_id
    where c.id = ${contactId} and c.workspace_id = ${workspaceId}
    order by (split_part(x.normalized_name, ' ', -1) = split_part(c.normalized_name, ' ', -1)) desc, x.full_name limit 100`;
}

/**
 * The owner knows this person's address (a card, an intro, an earlier email) though no page publishes it. It is stored as
 * verified by the owner, and the person goes back in line so the next run writes their email. Suppression, duplicate checks
 * and approval still apply to that email like any other.
 */
export async function giveContactEmail(sql: Sql, workspaceId: string, projectId: string, contactId: string, email: string) {
  const address = email.trim();
  if (!isValidEmail(address)) throw new Error("That doesn't look like an email address.");
  const normalized = normalizeEmail(address);
  return sql.begin(async (tx) => {
    const [link] = await tx`select c.full_name from project_contacts pc join contacts c on c.id = pc.contact_id join projects p on p.id = pc.project_id
      where pc.project_id = ${projectId} and pc.contact_id = ${contactId} and p.workspace_id = ${workspaceId} and c.workspace_id = ${workspaceId}`;
    if (!link) throw new Error("That person isn't in this project.");
    const [taken] = await tx`select c.full_name from contact_email_addresses a join contacts c on c.id = a.contact_id
      where a.workspace_id = ${workspaceId} and a.email_normalized = ${normalized} and a.contact_id <> ${contactId}`;
    if (taken) throw new Error(`That address already belongs to ${taken.full_name}.`);
    await tx`insert into contact_email_addresses (workspace_id, contact_id, email, email_normalized, verified) values (${workspaceId}, ${contactId}, ${address}, ${normalized}, true)
      on conflict (workspace_id, email_normalized) do update set verified = true`;
    const verified = { status: "verified", detail: "Address given by you." };
    await tx`update project_candidates set stage = 'ready', last_error = null, updated_at = now(),
        payload = jsonb_set(jsonb_set(payload, '{candidate,email}', to_jsonb(${address}::text)), '{verification,email}', ${tx.json(verified)}::jsonb)
      where project_id = ${projectId} and contact_id = ${contactId} and stage in ('skipped', 'ready', 'needs_review') and payload ? 'verification'`;
    await tx`update project_contacts set next_action = 'Email will be written on the next run', updated_at = now() where project_id = ${projectId} and contact_id = ${contactId}`;
    return link.full_name as string;
  });
}

/** Mail services anyone can sign up for: sharing one says nothing about knowing the same people. */
const FREE_MAIL = new Set(["gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "msn.com", "yahoo.com", "icloud.com", "me.com", "mac.com", "aol.com", "proton.me", "protonmail.com", "gmx.com", "mail.com", "yandex.com", "zoho.com", "fastmail.com", "qq.com", "163.com"]);

/** "cs.stanford.edu" and "stanford.edu" are the same place. Keeps the last two labels (three for "ox.ac.uk"-style names). */
export function orgDomain(email: string) {
  const host = normalizeEmail(email).split("@")[1] ?? "";
  const parts = host.split(".").filter(Boolean);
  const keep = parts.length >= 3 && /^(ac|co|edu|gov|org|com|net)$/.test(parts.at(-2)!) && parts.at(-1)!.length === 2 ? 3 : 2;
  return parts.slice(-keep).join(".");
}

export type WarmPath = { contactId: string; name: string; email: string; organization: string | null; messages: number; lastAt: Date; why: "same_place" | "same_thread" };

/**
 * People the owner already knows who are linked to this person: they work at the same place, or were on a thread with them.
 * "Knows" means mail went both ways (the owner wrote to them and they wrote back). Reads only the mail Atlas keeps.
 * At most two, the ones with the most mail first.
 */
export async function warmPaths(sql: Db, workspaceId: string, contactId: string): Promise<WarmPath[]> {
  const [t] = await sql`select c.id, c.organization_id from contacts c where c.id = ${contactId} and c.workspace_id = ${workspaceId}`;
  if (!t) return [];
  const targetEmails = new Set((await sql`select email_normalized from contact_email_addresses where workspace_id = ${workspaceId} and contact_id = ${contactId}`).map((r) => r.email_normalized as string));
  const domains = new Set([...targetEmails].map(orgDomain).filter((d) => d && !FREE_MAIL.has(d)));
  const own = new Set((await sql`select email from email_accounts where workspace_id = ${workspaceId}`).filter((r) => r.email).map((r) => normalizeEmail(r.email)));
  const people = await sql<{ contact_id: string; email_normalized: string; email: string; full_name: string; organization_id: string | null; organization: string | null }[]>`
    select a.contact_id, a.email_normalized, a.email, c.full_name, c.organization_id, o.name as organization
    from contact_email_addresses a join contacts c on c.id = a.contact_id left join organizations o on o.id = c.organization_id
    where a.workspace_id = ${workspaceId} and c.workspace_id = ${workspaceId} and a.contact_id <> ${contactId} and c.merged_into is null`;
  if (!people.length) return [];
  const byEmail = new Map(people.filter((p) => !own.has(p.email_normalized)).map((p) => [p.email_normalized, p]));
  // Auto-replies and bounces are not someone writing back.
  const mail = await sql<{ thread_id: string; direction: string; from_email: string; to_emails: string[]; cc_emails: string[]; sent_at: Date }[]>`
    select thread_id, direction, from_email, to_emails, cc_emails, sent_at from email_messages
    where workspace_id = ${workspaceId} and is_draft = false and coalesce(classification, '') not in ('automatic_response', 'delivery_failure')
    order by sent_at desc limit 5000`;
  const stats = new Map<string, { wrote: number; heard: number; last: Date }>();
  const threadsOf = new Map<string, Set<string>>(); // thread → everyone on it
  for (const m of mail) {
    // A message can lack a sender or carry an empty recipient (imported or odd mail): skip those, never fail on them.
    const to = [...(m.to_emails ?? []), ...(m.cc_emails ?? [])].filter((e): e is string => typeof e === "string" && !!e.trim()).map(normalizeEmail);
    if (!m.from_email?.trim()) continue;
    const from = normalizeEmail(m.from_email);
    const on = threadsOf.get(m.thread_id) ?? new Set<string>();
    [from, ...to].forEach((e) => on.add(e));
    threadsOf.set(m.thread_id, on);
    const touch = (e: string, k: "wrote" | "heard") => {
      if (!byEmail.has(e)) return;
      const s = stats.get(e) ?? { wrote: 0, heard: 0, last: m.sent_at };
      s[k]++;
      if (m.sent_at > s.last) s.last = m.sent_at;
      stats.set(e, s);
    };
    if (m.direction === "outbound") to.forEach((e) => touch(e, "wrote"));
    else touch(from, "heard");
  }
  const sharedThread = new Set<string>();
  for (const on of threadsOf.values()) if ([...on].some((e) => targetEmails.has(e))) on.forEach((e) => sharedThread.add(e));
  const out = new Map<string, WarmPath>();
  for (const [email, s] of stats) {
    if (!s.wrote || !s.heard) continue; // both ways, or it isn't knowing someone
    const p = byEmail.get(email)!;
    const samePlace = (!!t.organization_id && p.organization_id === t.organization_id) || domains.has(orgDomain(email));
    const why = samePlace ? "same_place" : sharedThread.has(email) ? "same_thread" : null;
    if (!why) continue;
    const prev = out.get(p.contact_id);
    const messages = s.wrote + s.heard + (prev?.messages ?? 0);
    out.set(p.contact_id, { contactId: p.contact_id, name: p.full_name, email: prev?.email ?? p.email, organization: p.organization, messages, lastAt: prev && prev.lastAt > s.last ? prev.lastAt : s.last, why: prev?.why === "same_place" ? "same_place" : why });
  }
  return [...out.values()].sort((a, b) => b.messages - a.messages).slice(0, 2);
}

export interface ContactHistory {
  addresses: string[];
  /** Emails the user sent them: from Atlas, or found in the synced mailbox. Newest first, at most 5. */
  sent: { at: Date; subject: string | null; project: string | null }[];
  sentCount: number;
  firstSent: Date | null;
  /** Emails from them. */
  receivedCount: number;
  lastReceived: { at: Date; subject: string | null; classification: string | null } | null;
  /** Emails to them not sent yet (waiting for approval, approved or being sent). */
  unsent: { status: string; subject: string; project: string | null }[];
}

/**
 * Everything on record between the user and one person, across all their addresses: what Atlas sent, what the synced
 * mailbox shows the user sent or received, and emails not sent yet. "Have I contacted him before?" is answered from this.
 */
export async function contactHistory(sql: Db, workspaceId: string, contactId: string): Promise<ContactHistory> {
  const addresses = (await sql<{ e: string }[]>`select email_normalized as e from contact_email_addresses where workspace_id = ${workspaceId} and contact_id = ${contactId}`).map((r) => r.e);
  const addr = addresses.length ? addresses : ["\u0000"]; // matches nothing
  // One row per email: a send recorded by Atlas and the same message seen by sync are the same email.
  const sent = await sql<{ at: Date; subject: string | null; project: string | null; key: string }[]>`
    select at, subject, project, key from (
      select s.sent_at as at, s.subject, p.title as project, coalesce(s.provider_message_id, s.rfc_message_id, s.id::text) as key
        from sent_messages s left join projects p on p.id = s.project_id
        where s.workspace_id = ${workspaceId} and (s.contact_id = ${contactId} or s.to_email_normalized in ${sql(addr)})
      union all
      select m.sent_at, m.subject, null, coalesce(m.provider_message_id, m.rfc_message_id)
        from email_messages m where m.workspace_id = ${workspaceId} and m.direction = 'outbound' and not m.is_draft
          and exists (select 1 from unnest(m.to_emails) t where lower(t) in ${sql(addr)})
    ) x order by at desc nulls last`;
  const seen = new Set<string>();
  const unique = sent.filter((r) => (seen.has(r.key) ? false : (seen.add(r.key), true)));
  const [rec] = await sql<{ n: number }[]>`select count(*)::int as n from email_messages where workspace_id = ${workspaceId} and direction = 'inbound' and lower(from_email) in ${sql(addr)}
    and coalesce(classification, '') not in ('automatic_response', 'delivery_failure')`;
  const [last] = await sql<{ at: Date; subject: string | null; classification: string | null }[]>`select sent_at as at, subject, classification from email_messages
    where workspace_id = ${workspaceId} and direction = 'inbound' and lower(from_email) in ${sql(addr)} and coalesce(classification, '') not in ('automatic_response', 'delivery_failure')
    order by sent_at desc limit 1`;
  const unsent = await sql<{ status: string; subject: string; project: string | null }[]>`select d.status, v.subject, p.title as project from email_drafts d
    join draft_versions v on v.draft_id = d.id and v.version = d.current_version left join projects p on p.id = d.project_id
    where d.workspace_id = ${workspaceId} and (d.contact_id = ${contactId} or d.recipient_email_normalized in ${sql(addr)})
      and d.status in ('pending_approval', 'approved', 'queued', 'sending') order by d.created_at desc limit 5`;
  return {
    addresses, sent: unique.slice(0, 5), sentCount: unique.length, firstSent: unique.at(-1)?.at ?? null,
    receivedCount: rec.n, lastReceived: last ?? null, unsent,
  };
}

/** The history as one plain line for Ask Atlas ("You emailed them 2 times: …"). */
export function describeHistory(name: string, h: ContactHistory, day: (d: Date | string | null) => string): string {
  const parts = [
    h.sentCount
      ? `You emailed ${name} ${h.sentCount === 1 ? "once" : `${h.sentCount} times`}${h.sentCount > 1 ? `, first on ${day(h.firstSent)}` : ""}: ${h.sent.map((s) => `${day(s.at)} “${s.subject ?? "(no subject)"}”${s.project ? ` (project ${s.project})` : ""}`).join("; ")}${h.sentCount > h.sent.length ? "; …" : ""}.`
      : `You have never emailed ${name}${h.addresses.length ? ` at ${h.addresses.join(", ")}` : " (no address on record)"}.`,
    h.receivedCount ? `They wrote to you ${h.receivedCount === 1 ? "once" : `${h.receivedCount} times`}, last on ${day(h.lastReceived!.at)} “${h.lastReceived!.subject ?? ""}”${h.lastReceived!.classification ? ` (${h.lastReceived!.classification})` : ""}.` : "They have not written to you.",
    h.unsent.length ? `Not sent yet: ${h.unsent.map((u) => `“${u.subject}” (${u.status.replace(/_/g, " ")}${u.project ? `, project ${u.project}` : ""})`).join("; ")}.` : "",
  ];
  return parts.filter(Boolean).join(" ");
}
