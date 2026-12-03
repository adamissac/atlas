/** Normalized email provider interface (Gmail, Outlook, simulated). */

export interface OutgoingAttachment {
  filename: string;
  mimeType: string;
  data: Buffer;
}

export interface OutgoingMessage {
  from: string;
  fromName?: string;
  to: string;
  subject: string;
  bodyText: string;
  rfcMessageId: string; // we always set our own Message-ID so ambiguous sends can be reconciled
  inReplyTo?: string;
  references?: string;
  threadId?: string;
  attachments: OutgoingAttachment[];
}

export interface ProviderMessage {
  id: string;
  threadId: string;
  rfcMessageId?: string;
  inReplyTo?: string;
  references?: string;
  from: string;
  fromName?: string;
  to: string[];
  cc: string[];
  subject: string;
  snippet: string;
  bodyText: string;
  date: Date;
  labels: string[];
  isDraft: boolean;
  isUnread: boolean;
  attachments: { filename: string; mimeType: string; size: number }[];
}

export interface SendResult {
  messageId: string;
  threadId: string;
}

export interface MailboxDraft {
  draftId: string;
  messageId: string;
  threadId: string;
}

export interface HistoryResult {
  messageIds: string[];
  historyId: string;
  expired: boolean;
}

export class ProviderError extends Error {
  constructor(message: string, public kind: "auth" | "rate_limit" | "not_found" | "timeout" | "network" | "permission" | "other", public status?: number) {
    super(message);
  }
  /** True when we cannot know whether a mutating request took effect. */
  get ambiguous() {
    return this.kind === "timeout" || this.kind === "network" || (this.status !== undefined && this.status >= 500);
  }
}

export interface EmailProvider {
  readonly kind: "gmail" | "outlook" | "simulated";
  getProfile(): Promise<{ email: string; historyId?: string }>;
  search(query: string, max?: number): Promise<string[]>;
  getMessage(id: string): Promise<ProviderMessage>;
  getThread(threadId: string): Promise<ProviderMessage[]>;
  /** One page of search results; used for resumable history backfill. */
  searchPage(query: string, pageToken?: string, pageSize?: number): Promise<{ ids: string[]; nextPageToken?: string }>;
  listDrafts(max?: number): Promise<{ draftId: string; messageId: string }[]>;
  /** Current state of a mailbox draft, or null if it no longer exists (sent or deleted). */
  getDraft(draftId: string): Promise<MailboxDraft | null>;
  /** Delete a mailbox draft. Only ever called for unmodified drafts Atlas created itself. */
  deleteDraft(draftId: string): Promise<void>;
  /** Locate a draft we previously created, by the Message-ID header we set (reconciles ambiguous creates). */
  findDraftByRfcMessageId(rfcMessageId: string): Promise<MailboxDraft | null>;
  createDraft(msg: OutgoingMessage): Promise<{ draftId: string; messageId: string; threadId: string }>;
  send(msg: OutgoingMessage): Promise<SendResult>;
  /** Locate a message we previously submitted, by the Message-ID header we set. */
  findByRfcMessageId(rfcMessageId: string): Promise<SendResult | null>;
  history(startHistoryId: string): Promise<HistoryResult>;
}
