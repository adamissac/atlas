import type { Db } from "../db/client";
import type { EmailProvider } from "../email/types";
import { normalizeEmail } from "./normalize";

export interface DuplicateCheck {
  allowed: boolean;
  blockers: string[];   // any blocker prevents preparing/sending initial outreach
  warnings: string[];   // surfaced to the reviewer, does not block
  coverage: string[];   // which sources were actually checked
  existingRelationship: boolean;
  /** Mailboxes that could not be checked. Not a duplicate: outreach waits until they can be checked. */
  unavailable: string[];
}

/**
 * Cross-project, cross-account duplicate check performed before an initial email is prepared AND again before sending.
 * The database unique index on email_drafts is the final guarantee; this produces the human-readable reasons.
 */
export async function checkDuplicateOutreach(
  sql: Db,
  workspaceId: string,
  email: string,
  opts: { excludeDraftId?: string; providers?: { label: string; provider: EmailProvider }[]; unavailable?: string[]; orgId?: string | null } = {},
): Promise<DuplicateCheck> {
  const e = normalizeEmail(email);
  const r: DuplicateCheck = { allowed: true, blockers: [], warnings: [], coverage: ["atlas database"], existingRelationship: false, unavailable: [] };
  for (const label of opts.unavailable ?? []) {
    r.unavailable.push(label);
    r.blockers.push(`${label} needs reconnecting, so its past mail could not be checked.`);
  }

  const [supp] = await sql`select reason from contact_suppressions where workspace_id = ${workspaceId} and email_normalized = ${e}`;
  if (supp) r.blockers.push(`Recipient is on the do-not-contact list (${supp.reason}).`);

  // Every address known for the same contact (aliases).
  const aliasRows = await sql<{ email_normalized: string }[]>`
    select a2.email_normalized from contact_email_addresses a1
    join contact_email_addresses a2 on a2.contact_id = a1.contact_id
    where a1.workspace_id = ${workspaceId} and a1.email_normalized = ${e}`;
  const known = [...new Set([e, ...aliasRows.map((x) => x.email_normalized)])];
  // An address whose email bounced never reached the person: another address for them is not a second email to them.
  // The bounced address itself stays blocked (below).
  const bouncedRows = await sql<{ a: string }[]>`select a from unnest(${known}::text[]) a where exists (select 1 from email_messages m
    where m.workspace_id = ${workspaceId} and m.classification = 'delivery_failure' and m.body_text ilike '%' || a || '%')`;
  const bouncedSet = new Set(bouncedRows.map((x) => x.a));
  const addresses = known.filter((a) => a === e || !bouncedSet.has(a));

  const sent = await sql`select s.to_email_normalized, s.sent_at, s.source, p.title from sent_messages s left join projects p on p.id = s.project_id
    where s.workspace_id = ${workspaceId} and s.to_email_normalized in ${sql(addresses)} order by s.sent_at desc limit 5`;
  for (const s of sent) {
    r.blockers.push(`Already emailed ${s.to_email_normalized} on ${new Date(s.sent_at).toISOString().slice(0, 10)}${s.title ? ` (project “${s.title}”)` : s.source === "atlas" ? " (sent from Atlas)" : " (found in mailbox history)"}.`);
    r.existingRelationship = true;
  }

  const drafts = await sql`select d.id, d.status, p.title from email_drafts d join projects p on p.id = d.project_id
    where d.workspace_id = ${workspaceId} and d.recipient_email_normalized in ${sql(addresses)} and d.kind = 'initial'
      and d.status not in ('rejected','superseded','failed') ${opts.excludeDraftId ? sql`and d.id <> ${opts.excludeDraftId}` : sql``}`;
  for (const d of drafts) r.blockers.push(`An initial email to this person is already ${d.status.replace("_", " ")} in project “${d.title}”.`);

  const convo = await sql`select count(*)::int as n, bool_or(m.classification = 'delivery_failure') as bounced from email_messages m
    where m.workspace_id = ${workspaceId} and (lower(m.from_email) in ${sql(addresses)} or exists (select 1 from unnest(m.to_emails) t where lower(t) in ${sql(addresses)}))`;
  if (convo[0].n > 0) {
    r.blockers.push(`Existing conversation found in synced mailbox (${convo[0].n} message${convo[0].n > 1 ? "s" : ""}). Surface the relationship instead of starting a new thread.`);
    r.existingRelationship = true;
  }
  const bounced = await sql`select 1 from email_messages where workspace_id = ${workspaceId} and classification = 'delivery_failure'
    and body_text ilike ${"%" + e + "%"} limit 1`;
  if (bounced.length || convo[0].bounced) r.blockers.push("A previous email to this address bounced.");

  if (opts.orgId) {
    const [org] = await sql`select count(*)::int as n from sent_messages s join contacts c on c.id = s.contact_id
      where s.workspace_id = ${workspaceId} and c.organization_id = ${opts.orgId} and s.sent_at > now() - interval '30 days'`;
    if (org.n >= 3) r.warnings.push(`${org.n} people at this organization were contacted in the last 30 days.`);
  }

  // Mailbox drafts Atlas itself saved for the draft being re-checked are not "someone else's" draft. Editing a draft in
  // Gmail replaces its message id, so a copy is recognised by the message its Gmail draft holds now, never by thread
  // alone: another draft the person started in the same thread is still theirs, not Atlas's.
  const own = opts.excludeDraftId
    ? await sql`select provider_draft_id, provider_message_id from outbox_jobs where workspace_id = ${workspaceId} and draft_id = ${opts.excludeDraftId}
        and action = 'provider_draft' and status = 'succeeded' and provider_draft_id is not null`
    : [];
  const ownMessageIds = new Set(own.map((row) => String(row.provider_message_id)));
  for (const { label, provider } of opts.providers ?? []) {
    try {
      let current: Set<string> | null = null;
      const ownNow = async () => {
        if (!current) {
          current = new Set<string>();
          for (const row of own) {
            const d = await provider.getDraft(row.provider_draft_id).catch(() => null);
            if (d) current.add(d.messageId);
          }
        }
        return current;
      };
      for (const a of addresses) {
        const sentIds = await provider.search(`in:sent to:${a}`, 3);
        if (sentIds.length) { r.blockers.push(`${label}: found ${sentIds.length} previously sent message(s) to ${a}.`); r.existingRelationship = true; }
        const draftIds = await provider.search(`in:drafts to:${a}`, 5);
        let foreign = false;
        for (const id of draftIds) {
          if (ownMessageIds.has(id)) continue;
          if (own.length && (await ownNow()).has(id)) continue;
          foreign = true;
        }
        if (foreign) {
          const detail = `${label}: an existing mailbox draft to ${a} exists.`;
          r.warnings.push(detail);
          r.blockers.push(detail);
        }
        const inbound = await provider.search(`from:${a}`, 3);
        if (inbound.length) { r.blockers.push(`${label}: you have received ${inbound.length} message(s) from ${a}.`); r.existingRelationship = true; }
      }
      r.coverage.push(label);
    } catch (err) {
      r.unavailable.push(label);
      r.blockers.push(`${label} could not be checked: ${(err as Error).message.slice(0, 120)}. Retry before outreach.`);
    }
  }
  if (!(opts.providers ?? []).length) r.warnings.push("No mailbox connected: duplicate check covers Atlas records only.");
  else if (!r.coverage.some((c) => /outlook/i.test(c))) r.warnings.push("Outlook is not connected, so Outlook mail was not checked.");

  r.allowed = r.blockers.length === 0;
  return r;
}
