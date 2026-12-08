import { randomUUID } from "node:crypto";
import type { EmailProvider, OutgoingMessage, ProviderMessage } from "./types";
import { atlasIdOf } from "./mime";
import { ProviderError } from "./types";

/**
 * In-memory mailbox used by automated tests and local demos (ATLAS_ENABLE_SIMULATED_PROVIDERS=1).
 * It never contacts any network service and is labelled “Simulated” everywhere in the UI.
 * Failure injection lets tests exercise ambiguous-send reconciliation.
 */
export class SimulatedMailbox implements EmailProvider {
  readonly kind = "simulated" as const;
  messages = new Map<string, ProviderMessage>();
  drafts = new Map<string, string>();
  historyCounter = 1;
  history_: { h: number; id: string }[] = [];
  /** next send: 'timeout_after_commit' delivers then throws a timeout; 'timeout_before_commit' throws without delivering */
  failNextSend: null | "timeout_after_commit" | "timeout_before_commit" | "rate_limit" = null;
  /** next draft create: 'timeout_after_commit' saves the draft then throws a timeout */
  failNextDraft: null | "timeout_after_commit" | "timeout_before_commit" = null;
  draftCreateCalls = 0;
  sendCalls = 0;

  constructor(public address = "me@simulated.test") {}

  async getProfile() {
    return { email: this.address, historyId: String(this.historyCounter) };
  }

  private add(m: ProviderMessage) {
    this.messages.set(m.id, m);
    this.history_.push({ h: ++this.historyCounter, id: m.id });
  }

  private materialize(msg: OutgoingMessage, labels: string[]): ProviderMessage {
    return {
      // Like Gmail: the stored Message-ID is the mailbox's own, not the one Atlas set; X-Atlas-Id is kept.
      id: randomUUID(), threadId: msg.threadId ?? randomUUID(), rfcMessageId: `<${randomUUID()}@mail.simulated.test>`, atlasId: atlasIdOf(msg.rfcMessageId), inReplyTo: msg.inReplyTo,
      references: msg.references, from: this.address, to: [msg.to], cc: [], subject: msg.subject, snippet: msg.bodyText.slice(0, 120),
      bodyText: msg.bodyText, date: new Date(), labels, isDraft: labels.includes("DRAFT"), isUnread: false,
      attachments: msg.attachments.map((a) => ({ filename: a.filename, mimeType: a.mimeType, size: a.data.length })),
    };
  }

  /** Test helper: simulate an inbound reply. */
  receive(p: { from: string; fromName?: string; replyTo?: string; subject: string; body: string; threadId?: string; inReplyTo?: string }) {
    const m: ProviderMessage = {
      id: randomUUID(), threadId: p.threadId ?? randomUUID(), rfcMessageId: `<${randomUUID()}@sim>`, inReplyTo: p.inReplyTo,
      references: p.inReplyTo, from: p.from, fromName: p.fromName, replyTo: p.replyTo, to: [this.address], cc: [], subject: p.subject, snippet: p.body.slice(0, 120),
      bodyText: p.body, date: new Date(), labels: ["INBOX", "UNREAD"], isDraft: false, isUnread: true, attachments: [],
    };
    this.add(m);
    return m;
  }

  /** Supports the subset of Gmail search syntax Atlas uses: from:, to:, in:sent, in:drafts, rfc822msgid:. */
  async search(query: string) {
    const q = query.toLowerCase();
    const rfc = q.match(/rfc822msgid:(\S+)/)?.[1];
    const emails: string[] = q.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/g) ?? [];
    const hasFrom = /from:/.test(q);
    const hasTo = /to:/.test(q);
    return [...this.messages.values()]
      .filter((m) => {
        if (rfc) return !!m.rfcMessageId?.toLowerCase().includes(rfc);
        if (q.includes("in:sent") && !m.labels.includes("SENT")) return false;
        if (q.includes("in:drafts") !== m.isDraft) return false;
        if (!emails.length) return true;
        const fromHit = hasFrom && emails.includes(m.from.toLowerCase());
        const toHit = hasTo && m.to.some((t) => emails.includes(t.toLowerCase()));
        return fromHit || toHit;
      })
      .map((m) => m.id);
  }

  async getMessage(id: string) {
    const m = this.messages.get(id);
    if (!m) throw new ProviderError("not found", "not_found", 404);
    return m;
  }

  async getThread(threadId: string) {
    return [...this.messages.values()].filter((m) => m.threadId === threadId).sort((a, b) => +a.date - +b.date);
  }

  async searchPage(query: string, pageToken?: string, pageSize = 100) {
    const all = await this.search(query);
    const start = Number(pageToken ?? 0);
    const ids = all.slice(start, start + pageSize);
    return { ids, nextPageToken: start + pageSize < all.length ? String(start + pageSize) : undefined };
  }

  async getDraft(draftId: string) {
    const messageId = this.drafts.get(draftId);
    const m = messageId ? this.messages.get(messageId) : undefined;
    return m ? { draftId, messageId: m.id, threadId: m.threadId } : null;
  }

  async deleteDraft(draftId: string) {
    const messageId = this.drafts.get(draftId);
    if (messageId) this.messages.delete(messageId);
    this.drafts.delete(draftId);
  }

  async findOwnDraft(rfc: string, to: string) {
    for (const [draftId, messageId] of this.drafts) {
      const m = this.messages.get(messageId);
      if (m?.atlasId === atlasIdOf(rfc) && m.to.includes(to)) return { draftId, messageId, threadId: m.threadId };
    }
    return null;
  }

  /** Test helper: the user edits a draft in the mailbox UI (Gmail replaces the draft's message). */
  editDraftInMailbox(draftId: string, body: string) {
    const old = this.messages.get(this.drafts.get(draftId)!)!;
    this.messages.delete(old.id);
    const m = { ...old, id: randomUUID(), bodyText: body, snippet: body.slice(0, 120) };
    this.add(m);
    this.drafts.set(draftId, m.id);
    return m;
  }

  /** Test helper: the user presses Send on a draft in the mailbox UI. */
  sendDraftFromMailbox(draftId: string) {
    const m = this.messages.get(this.drafts.get(draftId)!)!;
    this.drafts.delete(draftId);
    this.messages.delete(m.id);
    const sent = { ...m, id: randomUUID(), labels: ["SENT"], isDraft: false, date: new Date() };
    this.add(sent);
    return sent;
  }

  async listDrafts() {
    return [...this.drafts.entries()].map(([draftId, messageId]) => ({ draftId, messageId }));
  }

  async createDraft(msg: OutgoingMessage) {
    this.draftCreateCalls++;
    const mode = this.failNextDraft;
    this.failNextDraft = null;
    if (mode === "timeout_before_commit") throw new ProviderError("timeout", "timeout");
    const m = this.materialize(msg, ["DRAFT"]);
    this.add(m);
    const draftId = randomUUID();
    this.drafts.set(draftId, m.id);
    if (mode === "timeout_after_commit") throw new ProviderError("timeout", "timeout");
    return { draftId, messageId: m.id, threadId: m.threadId };
  }

  async send(msg: OutgoingMessage) {
    this.sendCalls++;
    const mode = this.failNextSend;
    this.failNextSend = null;
    if (mode === "rate_limit") throw new ProviderError("rate limited", "rate_limit", 429);
    if (mode === "timeout_before_commit") throw new ProviderError("timeout", "timeout");
    const m = this.materialize(msg, ["SENT"]);
    this.add(m);
    if (mode === "timeout_after_commit") throw new ProviderError("timeout", "timeout");
    return { messageId: m.id, threadId: m.threadId };
  }

  async findOwnSent(rfc: string, to: string) {
    const m = [...this.messages.values()].find((x) => x.atlasId === atlasIdOf(rfc) && x.to.includes(to) && x.labels.includes("SENT"));
    return m ? { messageId: m.id, threadId: m.threadId } : null;
  }

  async history(start: string) {
    const s = Number(start);
    return { messageIds: this.history_.filter((h) => h.h > s).map((h) => h.id), historyId: String(this.historyCounter), expired: false };
  }
}

const g = globalThis as unknown as { __atlasSimMailboxes?: Map<string, SimulatedMailbox> };
export function simulatedMailbox(address: string) {
  g.__atlasSimMailboxes ??= new Map();
  let m = g.__atlasSimMailboxes.get(address);
  if (!m) g.__atlasSimMailboxes.set(address, (m = new SimulatedMailbox(address)));
  return m;
}
