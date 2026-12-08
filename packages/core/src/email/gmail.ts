import { redact } from "../security/crypto";
import { atlasIdOf, buildMime, toBase64Url } from "./mime";
import type { GoogleClient } from "./google-client";
import type { EmailProvider, HistoryResult, OutgoingMessage, ProviderMessage, SendResult } from "./types";
import { ProviderError } from "./types";

/**
 * Gmail via the official REST API (https://developers.google.com/gmail/api/reference/rest).
 * Scopes: gmail.readonly (sync/search/duplicate checks) + gmail.compose (create drafts, send).
 */
export const GMAIL_SCOPES = [
  "openid",
  "email",
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/gmail.compose",
];

const API = "https://gmail.googleapis.com/gmail/v1/users/me";

export interface GoogleTokens {
  access_token: string;
  refresh_token?: string;
  expires_at: number; // epoch ms
  scope?: string;
  /** The OAuth client that issued these tokens; a refresh must use the same one. */
  client_id?: string;
}

type ClientCreds = Pick<GoogleClient, "clientId" | "clientSecret">;

export function googleAuthUrl(client: ClientCreds, state: string, codeChallenge: string, redirectUri: string, loginHint?: string) {
  const p = new URLSearchParams({
    client_id: client.clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: GMAIL_SCOPES.join(" "),
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    state,
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
  });
  if (loginHint) p.set("login_hint", loginHint);
  return `https://accounts.google.com/o/oauth2/v2/auth?${p}`;
}

/** RFC 6749 §2.3.1: id and secret are form-urlencoded, then base64 of "id:secret". */
export function basicClientAuth(id: string, secret: string) {
  const enc = (s: string) => encodeURIComponent(s).replace(/%20/g, "+");
  return `Basic ${Buffer.from(`${enc(id)}:${enc(secret)}`).toString("base64")}`;
}

async function tokenRequest(client: ClientCreds, body: Record<string, string>): Promise<GoogleTokens & { id_token?: string }> {
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    // Client authentication via HTTP Basic (RFC 6749 §2.3.1, supported by Google), so the secret never sits in the body.
    headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: basicClientAuth(client.clientId, client.clientSecret) },
    body: new URLSearchParams(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const kind = ["invalid_grant", "invalid_client", "unauthorized_client"].includes(j.error) ? "auth" : "other";
    throw new ProviderError(`Google token error: ${j.error ?? r.status} ${j.error_description ?? ""}`.trim(), kind, r.status);
  }
  return { access_token: j.access_token, refresh_token: j.refresh_token, expires_at: Date.now() + (j.expires_in ?? 3600) * 1000, scope: j.scope, id_token: j.id_token, client_id: client.clientId };
}

export const exchangeGoogleCode = (client: ClientCreds, code: string, verifier: string, redirectUri: string) =>
  tokenRequest(client, { grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: redirectUri });

export async function refreshGoogleToken(client: ClientCreds, t: GoogleTokens): Promise<GoogleTokens> {
  if (!t.refresh_token) throw new ProviderError("No refresh token; reauthorization required", "auth");
  if (t.client_id && t.client_id !== client.clientId) throw new ProviderError("This mailbox was connected with a different Google OAuth client. Reconnect it.", "auth");
  const n = await tokenRequest(client, { grant_type: "refresh_token", refresh_token: t.refresh_token });
  return { ...t, access_token: n.access_token, expires_at: n.expires_at, scope: n.scope ?? t.scope, client_id: client.clientId };
}

export async function revokeGoogleToken(token: string) {
  await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(token)}`, { method: "POST" }).catch(() => {});
}

type Header = { name: string; value: string };
type Part = { mimeType: string; filename?: string; headers?: Header[]; body?: { data?: string; size?: number; attachmentId?: string }; parts?: Part[] };

function decodeBody(data?: string) {
  return data ? Buffer.from(data, "base64url").toString("utf8") : "";
}

function walkParts(p: Part, out: { text: string[]; html: string[]; attachments: { filename: string; mimeType: string; size: number }[] }) {
  if (p.filename && p.body?.attachmentId) out.attachments.push({ filename: p.filename, mimeType: p.mimeType, size: p.body.size ?? 0 });
  else if (p.mimeType === "text/plain") out.text.push(decodeBody(p.body?.data));
  else if (p.mimeType === "text/html") out.html.push(decodeBody(p.body?.data));
  p.parts?.forEach((c) => walkParts(c, out));
}

export function htmlToText(html: string) {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h\d)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function parseAddress(v: string): { email: string; name?: string } {
  const m = v.match(/^\s*"?([^"<]*)"?\s*<([^>]+)>\s*$/);
  if (m) return { name: m[1].trim() || undefined, email: m[2].trim() };
  return { email: v.trim() };
}

export function splitAddresses(v?: string) {
  if (!v) return [];
  return v.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map((s) => parseAddress(s).email).filter(Boolean);
}

export function parseGmailMessage(m: { id: string; threadId: string; labelIds?: string[]; snippet?: string; internalDate?: string; payload: Part }): ProviderMessage {
  const headers = new Map((m.payload.headers ?? []).map((h) => [h.name.toLowerCase(), h.value]));
  const out = { text: [] as string[], html: [] as string[], attachments: [] as { filename: string; mimeType: string; size: number }[] };
  walkParts(m.payload, out);
  const from = parseAddress(headers.get("from") ?? "");
  const labels = m.labelIds ?? [];
  return {
    id: m.id,
    threadId: m.threadId,
    rfcMessageId: headers.get("message-id"),
    atlasId: headers.get("x-atlas-id"),
    inReplyTo: headers.get("in-reply-to"),
    references: headers.get("references"),
    from: from.email,
    fromName: from.name,
    replyTo: splitAddresses(headers.get("reply-to"))[0],
    to: splitAddresses(headers.get("to")),
    cc: splitAddresses(headers.get("cc")),
    subject: headers.get("subject") ?? "",
    snippet: m.snippet ?? "",
    bodyText: (out.text.join("\n") || htmlToText(out.html.join("\n"))).slice(0, 100_000),
    date: new Date(Number(m.internalDate ?? Date.now())),
    labels,
    isDraft: labels.includes("DRAFT"),
    isUnread: labels.includes("UNREAD"),
    attachments: out.attachments,
  };
}

export class GmailProvider implements EmailProvider {
  readonly kind = "gmail" as const;
  constructor(private getAccessToken: () => Promise<string>, private timeoutMs = 30_000) {}

  private async call<T>(path: string, init: RequestInit = {}): Promise<T> {
    const token = await this.getAccessToken();
    let r: Response;
    try {
      r = await fetch(`${API}${path}`, {
        ...init,
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(init.headers ?? {}) },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      const name = (e as Error).name;
      throw new ProviderError(`Gmail request failed: ${redact((e as Error).message)}`, name === "TimeoutError" || name === "AbortError" ? "timeout" : "network");
    }
    if (!r.ok) {
      const text = redact(await r.text());
      const kind = r.status === 401 ? "auth" : r.status === 403 ? (/rate|quota/i.test(text) ? "rate_limit" : "permission") : r.status === 429 ? "rate_limit" : r.status === 404 ? "not_found" : "other";
      throw new ProviderError(`Gmail API ${r.status}: ${text.slice(0, 500)}`, kind, r.status);
    }
    if (r.status === 204) return undefined as T;
    const text = await r.text();
    return (text ? JSON.parse(text) : undefined) as T;
  }

  async getProfile() {
    const p = await this.call<{ emailAddress: string; historyId: string }>("/profile");
    return { email: p.emailAddress, historyId: p.historyId };
  }

  async search(query: string, max = 50) {
    const ids: string[] = [];
    let pageToken: string | undefined;
    do {
      const r = await this.searchPage(query, pageToken, Math.min(max - ids.length, 100));
      ids.push(...r.ids);
      pageToken = r.nextPageToken;
    } while (pageToken && ids.length < max);
    return ids;
  }

  async searchPage(query: string, pageToken?: string, pageSize = 100) {
    const q = new URLSearchParams({ q: query, maxResults: String(Math.max(1, Math.min(pageSize, 500))) });
    if (pageToken) q.set("pageToken", pageToken);
    const r = await this.call<{ messages?: { id: string }[]; nextPageToken?: string }>(`/messages?${q}`);
    return { ids: (r.messages ?? []).map((m) => m.id), nextPageToken: r.nextPageToken };
  }

  async getMessage(id: string) {
    return parseGmailMessage(await this.call(`/messages/${id}?format=full`));
  }

  async getThread(threadId: string) {
    const t = await this.call<{ messages: Parameters<typeof parseGmailMessage>[0][] }>(`/threads/${threadId}?format=full`);
    return t.messages.map(parseGmailMessage);
  }

  async listDrafts(max = 100) {
    const r = await this.call<{ drafts?: { id: string; message: { id: string } }[] }>(`/drafts?maxResults=${max}`);
    return (r.drafts ?? []).map((d) => ({ draftId: d.id, messageId: d.message.id }));
  }

  async getDraft(draftId: string) {
    try {
      const d = await this.call<{ id: string; message: { id: string; threadId: string } }>(`/drafts/${encodeURIComponent(draftId)}?format=minimal`);
      return { draftId: d.id, messageId: d.message.id, threadId: d.message.threadId };
    } catch (e) {
      if (e instanceof ProviderError && e.kind === "not_found") return null;
      throw e;
    }
  }

  async deleteDraft(draftId: string) {
    try {
      await this.call(`/drafts/${encodeURIComponent(draftId)}`, { method: "DELETE" });
    } catch (e) {
      if (!(e instanceof ProviderError && e.kind === "not_found")) throw e;
    }
  }

  /** Just the headers Atlas needs to recognise its own message. */
  private async ownership(id: string) {
    const m = await this.call<{ threadId: string; labelIds?: string[]; payload: { headers?: Header[] } }>(
      `/messages/${encodeURIComponent(id)}?format=metadata&metadataHeaders=X-Atlas-Id&metadataHeaders=Message-ID`);
    const h = new Map((m.payload.headers ?? []).map((x) => [x.name.toLowerCase(), x.value.trim()]));
    return { threadId: m.threadId, labels: m.labelIds ?? [], atlasId: h.get("x-atlas-id"), messageId: h.get("message-id") };
  }

  async findOwnDraft(rfc: string, to: string) {
    let pageToken: string | undefined;
    for (let page = 0; page < 4; page++) { // up to 200 drafts to this recipient
      const q = new URLSearchParams({ q: `to:${to}`, maxResults: "50" });
      if (pageToken) q.set("pageToken", pageToken);
      const r = await this.call<{ drafts?: { id: string; message: { id: string } }[]; nextPageToken?: string }>(`/drafts?${q}`);
      for (const d of r?.drafts ?? []) {
        const o = await this.ownership(d.message.id);
        if (o.atlasId === atlasIdOf(rfc) || o.messageId === rfc) return { draftId: d.id, messageId: d.message.id, threadId: o.threadId };
      }
      pageToken = r?.nextPageToken;
      if (!pageToken) break;
    }
    return null;
  }

  async createDraft(msg: OutgoingMessage) {
    const r = await this.call<{ id: string; message: { id: string; threadId: string } }>("/drafts", {
      method: "POST",
      body: JSON.stringify({ message: { raw: toBase64Url(buildMime(msg)), threadId: msg.threadId } }),
    });
    return { draftId: r.id, messageId: r.message.id, threadId: r.message.threadId };
  }

  async send(msg: OutgoingMessage): Promise<SendResult> {
    const r = await this.call<{ id: string; threadId: string }>("/messages/send", {
      method: "POST",
      body: JSON.stringify({ raw: toBase64Url(buildMime(msg)), threadId: msg.threadId }),
    });
    return { messageId: r.id, threadId: r.threadId };
  }

  async findOwnSent(rfc: string, to: string) {
    for (const id of await this.search(`in:sent to:${to}`, 25)) {
      const o = await this.ownership(id);
      if ((o.atlasId === atlasIdOf(rfc) || o.messageId === rfc) && o.labels.includes("SENT") && !o.labels.includes("DRAFT")) return { messageId: id, threadId: o.threadId };
    }
    return null;
  }


  async history(startHistoryId: string): Promise<HistoryResult> {
    const ids = new Set<string>();
    let pageToken: string | undefined;
    let historyId = startHistoryId;
    try {
      do {
        const q = new URLSearchParams({ startHistoryId, historyTypes: "messageAdded", maxResults: "500" });
        if (pageToken) q.set("pageToken", pageToken);
        const r = await this.call<{ history?: { messagesAdded?: { message: { id: string } }[] }[]; historyId: string; nextPageToken?: string }>(`/history?${q}`);
        r.history?.forEach((h) => h.messagesAdded?.forEach((a) => ids.add(a.message.id)));
        historyId = r.historyId;
        pageToken = r.nextPageToken;
      } while (pageToken);
    } catch (e) {
      if (e instanceof ProviderError && e.kind === "not_found") return { messageIds: [], historyId, expired: true };
      throw e;
    }
    return { messageIds: [...ids], historyId, expired: false };
  }
}
