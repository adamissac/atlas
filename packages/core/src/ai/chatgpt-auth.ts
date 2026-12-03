import { createHash, createPublicKey, verify as cryptoVerify } from "node:crypto";
import type { Db, Sql, Tx } from "../db/client";
import { decrypt, encrypt, randomToken, redact } from "../security/crypto";
import { emitEvent } from "../domain/events";
import { AIProviderError } from "./types";

/**
 * Sign in with ChatGPT for open-source apps that run locally (OpenAI "registration and sign-in" flow).
 * Public client: no client secret. PKCE + state + nonce on every attempt. The first sign-in registers this installation
 * with client_id=dynamic_agent_client; later sign-ins reuse the issued client id. Tokens are stored encrypted in
 * ai_connections (provider 'chatgpt'), never in logs, URLs or the browser.
 */
export const OPENAI_AUTH = {
  issuer: "https://auth.openai.com",
  authorize: "https://auth.openai.com/api/accounts/authorize",
  token: "https://auth.openai.com/api/accounts/oauth/token",
  discovery: "https://auth.openai.com/.well-known/openid-configuration",
  resource: "https://api.openai.com/v1",
};
export type AuthEndpoints = typeof OPENAI_AUTH;
type Fetch = typeof fetch;

export const AGENT_NAME = "Atlas";
export const DYNAMIC_CLIENT = "dynamic_agent_client";
export const PLAN_SCOPE = "chatgpt.tokens.use.direct";
export const CHATGPT_SCOPES = `openid profile email offline_access resource.invoke ${PLAN_SCOPE}`;
export const CHATGPT_USAGE_URL = "https://chatgpt.com/settings/usage";
/** Refresh when less than this much access-token lifetime is left (a research turn takes minutes). */
const REFRESH_MARGIN_MS = 20 * 60_000;
const UNUSABLE_REFRESH = ["invalid_grant", "invalid_refresh_token", "token_expired", "refresh_token_expired", "refresh_token_invalidated", "refresh_token_reused"];

export const chatGPTRedirectUri = (port: number | string) => `http://127.0.0.1:${port}/auth/callback`;

/** Non-secret part of the stored connection. */
export interface ChatGPTConfig {
  email?: string;
  subject?: string;
  client_id?: string;
  scopes?: string[];
  expires_at?: string;
  plan_enabled?: boolean;
  connected_at?: string;
  welcomed?: boolean;
}
interface ChatGPTSecret {
  access_token: string;
  refresh_token: string;
  id_token: string;
  expires_at: string;
  earliest_refresh_at?: string | null;
}

export async function agentHostId(sql: Db): Promise<string> {
  const [row] = await sql`insert into installation default values on conflict (singleton) do update set singleton = true returning agent_host_id`;
  return row.agent_host_id;
}

export async function getChatGPTConnection(sql: Db, workspaceId: string) {
  const [c] = await sql<{ status: string; config: ChatGPTConfig; last_error: string | null; last_verified_at: Date | null; has_tokens: boolean }[]>`
    select status, config, last_error, last_verified_at, encrypted_secret is not null as has_tokens
    from ai_connections where workspace_id = ${workspaceId} and provider = 'chatgpt'`;
  return c ?? null;
}

/** Build the authorization URL and remember this attempt. `fresh` registers a new (or different) ChatGPT account. */
export async function startChatGPTSignIn(sql: Db, o: { workspaceId: string; userId: string; port: number | string; fresh?: boolean }, ep: AuthEndpoints = OPENAI_AUTH) {
  const existing = await getChatGPTConnection(sql, o.workspaceId);
  const saved = !o.fresh && existing?.config.client_id ? existing.config : null;
  const state = randomToken(24);
  const nonce = randomToken(24);
  const verifier = randomToken(48);
  const redirectUri = chatGPTRedirectUri(o.port);
  const clientId = saved?.client_id ?? DYNAMIC_CLIENT;
  const q = new URLSearchParams({
    client_id: clientId,
    ext_agent_host_id: await agentHostId(sql),
    response_type: "code",
    redirect_uri: redirectUri,
    scope: CHATGPT_SCOPES,
    resource: ep.resource,
    state,
    nonce,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
  });
  if (!saved) q.set("agent_name_hint", AGENT_NAME);
  else if (saved.email) q.set("login_hint", saved.email);
  // id_token_hint is only sent while tokens are kept (it is dropped on sign-out, as OpenAI asks).
  if (saved && existing?.has_tokens) {
    const s = await readSecret(sql, o.workspaceId);
    if (s?.id_token) q.set("id_token_hint", s.id_token);
  }
  await sql`delete from oauth_states where created_at < now() - interval '1 hour'`;
  await sql`insert into oauth_states (state, workspace_id, user_id, provider, code_verifier, meta)
    values (${state}, ${o.workspaceId}, ${o.userId}, 'chatgpt', ${verifier},
      ${sql.json({ nonce, client_id: clientId, redirect_uri: redirectUri, subject: saved?.subject ?? null })})`;
  return `${ep.authorize}?${q}`;
}

/** Handle the browser callback: validate state, exchange the code, verify identity and plan permission, save. */
export async function finishChatGPTSignIn(sql: Db, params: URLSearchParams, ep: AuthEndpoints = OPENAI_AUTH, f: Fetch = fetch) {
  const state = params.get("state") ?? "";
  const [st] = await sql`delete from oauth_states where state = ${state} and provider = 'chatgpt' and created_at > now() - interval '15 minutes' returning *`;
  if (!st) throw new Error("This sign-in link expired or was already used. Click Continue with ChatGPT again.");
  const workspaceId: string = st.workspace_id;
  const meta = st.meta as { nonce: string; client_id: string; redirect_uri: string; subject: string | null };
  const err = params.get("error");
  if (err) {
    throw new Error(err === "access_denied" ? "You didn't allow Atlas to use your ChatGPT plan. Nothing was changed." : `ChatGPT sign-in was not completed (${err}).`);
  }
  const returned = params.get("client_id");
  let clientId = meta.client_id;
  if (clientId === DYNAMIC_CLIENT) {
    if (!returned || returned === DYNAMIC_CLIENT) throw new Error("ChatGPT didn't finish registering Atlas. Please try again.");
    clientId = returned;
  } else if (returned && returned !== clientId) {
    throw new Error("ChatGPT returned a different app registration than the one Atlas asked for. Nothing was changed; please try again.");
  }

  const tokens = await tokenRequest(ep, f, {
    grant_type: "authorization_code", client_id: clientId, code: params.get("code") ?? "", code_verifier: st.code_verifier, redirect_uri: meta.redirect_uri, resource: ep.resource,
  });
  if (typeof tokens.id_token !== "string") throw new Error("ChatGPT did not return a verifiable identity. Please try signing in again.");
  const claims = await verifyIdToken(tokens.id_token, { issuer: ep.issuer, audience: clientId, nonce: meta.nonce }, ep, f);
  if (meta.subject && claims.sub !== meta.subject) {
    throw new Error("You signed in to a different ChatGPT account than the one connected. Nothing was changed. To switch accounts, use 'Use a different ChatGPT account'.");
  }
  const scopes = String(tokens.scope ?? params.get("scope") ?? "").split(/[\s+]+/).filter(Boolean);
  const planEnabled = scopes.includes(PLAN_SCOPE);
  const email = typeof claims.email === "string" ? claims.email : undefined;
  const now = Date.now();
  const cfg: ChatGPTConfig = {
    email, subject: claims.sub as string, client_id: clientId, scopes, plan_enabled: planEnabled,
    expires_at: new Date(now + Number(tokens.expires_in ?? 3600) * 1000).toISOString(), connected_at: new Date(now).toISOString(), welcomed: false,
  };
  const secret: ChatGPTSecret = {
    access_token: tokens.access_token, refresh_token: tokens.refresh_token, id_token: tokens.id_token, expires_at: cfg.expires_at!,
    earliest_refresh_at: tokens.earliest_refresh_at ? toIso(tokens.earliest_refresh_at) : null,
  };
  if (!tokens.access_token || !tokens.refresh_token) throw new Error("ChatGPT did not return usable credentials. Please try signing in again.");
  const [prev] = await sql`select config from ai_connections where workspace_id = ${workspaceId} and provider = 'chatgpt'`;
  if (prev?.config?.subject === cfg.subject && prev?.config?.welcomed) cfg.welcomed = true;
  await sql`insert into ai_connections (workspace_id, provider, encrypted_secret, status, last_verified_at, last_error, config)
    values (${workspaceId}, 'chatgpt', ${encrypt(JSON.stringify(secret))}, ${planEnabled ? "connected" : "error"}, ${new Date()},
      ${planEnabled ? null : "ChatGPT plan use wasn't allowed. Click Continue with ChatGPT and allow it, or use another AI option."}, ${sql.json(cfg as never)})
    on conflict (workspace_id, provider) do update set encrypted_secret = excluded.encrypted_secret, status = excluded.status,
      last_verified_at = excluded.last_verified_at, last_error = excluded.last_error, config = excluded.config`;
  await emitEvent(sql, {
    workspaceId, type: planEnabled ? "integration.connected" : "integration.error", severity: planEnabled ? "info" : "warning",
    message: planEnabled ? `Signed in with ChatGPT${email ? ` as ${email}` : ""}` : `Signed in with ChatGPT${email ? ` as ${email}` : ""}, but plan use was not allowed`,
  });
  return { workspaceId, email, planEnabled };
}

/** A usable access token for this workspace, refreshed if it is close to expiry. Refreshes are serialized with a row lock. */
export async function chatGPTAccessToken(sql: Db, workspaceId: string, ep: AuthEndpoints = OPENAI_AUTH, f: Fetch = fetch): Promise<{ token: string; email?: string }> {
  // Errors are returned (not thrown) from the transaction so that state changes such as clearing a revoked token commit.
  const inTx = <T,>(fn: (tx: Tx) => Promise<T>) => ("begin" in sql ? (sql as Sql).begin(fn) : (sql as Tx).savepoint(fn)) as Promise<T>;
  const r = await inTx(async (tx): Promise<{ token: string; email?: string } | { error: AIProviderError }> => {
    const [c] = await tx`select status, config, encrypted_secret from ai_connections where workspace_id = ${workspaceId} and provider = 'chatgpt' for update`;
    if (!c?.encrypted_secret) return { error: new AIProviderError("ChatGPT is not signed in. Open Integrations and click Continue with ChatGPT.", "auth") };
    const cfg = c.config as ChatGPTConfig;
    if (!cfg.plan_enabled) return { error: new AIProviderError("ChatGPT plan use isn't allowed for this sign-in. Open Integrations and click Continue with ChatGPT.", "auth") };
    const s = JSON.parse(decrypt(c.encrypted_secret)) as ChatGPTSecret;
    const left = new Date(s.expires_at).getTime() - Date.now();
    const tooEarly = s.earliest_refresh_at && Date.now() < new Date(s.earliest_refresh_at).getTime();
    if (left > REFRESH_MARGIN_MS || (tooEarly && left > 60_000)) return { token: s.access_token, email: cfg.email };

    let t: TokenResponse;
    try {
      t = await tokenRequest(ep, f, { grant_type: "refresh_token", client_id: cfg.client_id!, refresh_token: s.refresh_token, resource: ep.resource });
    } catch (e) {
      const code = (e as TokenError).code;
      if (code && UNUSABLE_REFRESH.includes(code)) {
        await tx`update ai_connections set encrypted_secret = null, status = 'error', last_error = 'ChatGPT sign-in expired or was revoked. Click Continue with ChatGPT to sign in again.'
          where workspace_id = ${workspaceId} and provider = 'chatgpt'`;
        return { error: new AIProviderError("ChatGPT sign-in expired or was revoked. Open Integrations and click Continue with ChatGPT.", "auth") };
      }
      if (code === "invalid_client") {
        await tx`update ai_connections set status = 'error', last_error = 'ChatGPT rejected this app registration (invalid_client). Use a different ChatGPT account to register again.'
          where workspace_id = ${workspaceId} and provider = 'chatgpt'`;
        return { error: new AIProviderError("ChatGPT rejected Atlas's registration. Open Integrations and sign in again.", "auth") };
      }
      // Network or server trouble: keep the credentials and try again later.
      return { error: new AIProviderError(`Couldn't renew the ChatGPT sign-in right now: ${redact((e as Error).message)}`, "rate_limit", 120) };
    }
    const scopes = t.scope ? String(t.scope).split(/\s+/).filter(Boolean) : cfg.scopes ?? [];
    const next: ChatGPTSecret = {
      access_token: t.access_token, refresh_token: t.refresh_token ?? s.refresh_token, id_token: t.id_token ?? s.id_token,
      expires_at: new Date(Date.now() + Number(t.expires_in ?? 3600) * 1000).toISOString(),
      earliest_refresh_at: t.earliest_refresh_at ? toIso(t.earliest_refresh_at) : null,
    };
    const planEnabled = scopes.includes(PLAN_SCOPE);
    await tx`update ai_connections set encrypted_secret = ${encrypt(JSON.stringify(next))}, status = ${planEnabled ? "connected" : "error"},
      config = ${tx.json({ ...cfg, scopes, plan_enabled: planEnabled, expires_at: next.expires_at } as never)}, last_error = ${planEnabled ? null : "ChatGPT plan use is no longer allowed. Click Continue with ChatGPT."}
      where workspace_id = ${workspaceId} and provider = 'chatgpt'`;
    if (!planEnabled) return { error: new AIProviderError("ChatGPT plan use is no longer allowed for this sign-in.", "auth") };
    return { token: next.access_token, email: cfg.email };
  });
  if ("error" in r) throw r.error;
  return r;
}

/** Sign out: revoke the refresh token at OpenAI, then clear tokens. The account/client mapping is kept for a later sign-in. */
export async function signOutChatGPT(sql: Db, workspaceId: string, ep: AuthEndpoints = OPENAI_AUTH, f: Fetch = fetch) {
  const [c] = await sql`select config, encrypted_secret from ai_connections where workspace_id = ${workspaceId} and provider = 'chatgpt'`;
  if (!c) return { revoked: true };
  let revoked = true;
  if (c.encrypted_secret) {
    revoked = false;
    try {
      const s = JSON.parse(decrypt(c.encrypted_secret)) as ChatGPTSecret;
      const disc = (await (await f(ep.discovery)).json()) as { revocation_endpoint?: string };
      if (disc.revocation_endpoint) {
        for (let attempt = 0; attempt < 3 && !revoked; attempt++) {
          const r = await f(disc.revocation_endpoint, {
            method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({ token: s.refresh_token, token_type_hint: "refresh_token", client_id: (c.config as ChatGPTConfig).client_id ?? "" }),
          }).catch(() => null);
          if (r?.ok) revoked = true;
          else if (r && r.status < 500) break;
          else await new Promise((res) => setTimeout(res, 500 * (attempt + 1)));
        }
      }
    } catch {
      revoked = false;
    }
  }
  await sql`update ai_connections set encrypted_secret = null, status = 'disconnected', last_error = null where workspace_id = ${workspaceId} and provider = 'chatgpt'`;
  await emitEvent(sql, { workspaceId, type: "integration.disconnected", severity: "info", message: revoked ? "Signed out of ChatGPT" : "Signed out of ChatGPT on this computer (OpenAI didn't confirm the revocation)" });
  return { revoked };
}

export async function markChatGPTWelcomed(sql: Db, workspaceId: string) {
  await sql`update ai_connections set config = config || '{"welcomed": true}'::jsonb where workspace_id = ${workspaceId} and provider = 'chatgpt'`;
}

async function readSecret(sql: Db, workspaceId: string): Promise<ChatGPTSecret | null> {
  const [c] = await sql`select encrypted_secret from ai_connections where workspace_id = ${workspaceId} and provider = 'chatgpt'`;
  return c?.encrypted_secret ? (JSON.parse(decrypt(c.encrypted_secret)) as ChatGPTSecret) : null;
}

const toIso = (v: unknown) => (typeof v === "number" ? new Date(v * 1000) : new Date(String(v))).toISOString();

interface TokenResponse { access_token: string; refresh_token: string; id_token?: string; expires_in?: number; scope?: string; earliest_refresh_at?: number | string }
class TokenError extends Error { constructor(message: string, public code?: string) { super(message); } }

async function tokenRequest(ep: AuthEndpoints, f: Fetch, form: Record<string, string>): Promise<TokenResponse> {
  const r = await f(ep.token, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" }, body: new URLSearchParams(form) });
  const text = await r.text();
  let body: Record<string, unknown> = {};
  try { body = JSON.parse(text); } catch { /* non-JSON error page */ }
  if (!r.ok) {
    const nested = body.error && typeof body.error === "object" ? (body.error as { code?: string; message?: string }) : null;
    const code = nested?.code ?? (typeof body.error === "string" ? body.error : undefined);
    const desc = nested?.message ?? (body.error_description as string | undefined) ?? text.slice(0, 200);
    throw new TokenError(`ChatGPT token request failed (${r.status}${code ? ` ${code}` : ""}): ${redact(String(desc))}`, code);
  }
  return body as unknown as TokenResponse;
}

// ───────────── ID token verification (RS256 / ES256 against OpenAI's published JWKS) ─────────────
const b64 = (s: string) => Buffer.from(s, "base64url");
type Jwk = Record<string, unknown> & { kid?: string };
let jwksCache: { uri: string; at: number; keys: Jwk[] } | null = null;

async function jwks(ep: AuthEndpoints, f: Fetch, kid: string | undefined) {
  const fresh = jwksCache && Date.now() - jwksCache.at < 3600_000 && (!kid || jwksCache.keys.some((k) => k.kid === kid));
  if (!fresh) {
    const disc = (await (await f(ep.discovery)).json()) as { jwks_uri?: string; issuer?: string };
    if (!disc.jwks_uri) throw new Error("OpenAI's sign-in configuration has no signing keys.");
    const set = (await (await f(disc.jwks_uri)).json()) as { keys?: Jwk[] };
    jwksCache = { uri: disc.jwks_uri, at: Date.now(), keys: set.keys ?? [] };
  }
  return jwksCache!.keys;
}

export async function verifyIdToken(idToken: string, want: { issuer: string; audience: string; nonce: string }, ep: AuthEndpoints = OPENAI_AUTH, f: Fetch = fetch) {
  const parts = idToken.split(".");
  if (parts.length !== 3) throw new Error("ChatGPT returned a malformed identity token.");
  const header = JSON.parse(b64(parts[0]).toString("utf8")) as { alg?: string; kid?: string };
  const claims = JSON.parse(b64(parts[1]).toString("utf8")) as Record<string, unknown>;
  const keys = await jwks(ep, f, header.kid);
  const jwk = keys.find((k) => (header.kid ? k.kid === header.kid : true));
  if (!jwk) throw new Error("ChatGPT's identity token was signed with an unknown key.");
  const key = createPublicKey({ key: jwk as never, format: "jwk" });
  const data = Buffer.from(`${parts[0]}.${parts[1]}`);
  const sig = b64(parts[2]);
  const ok =
    header.alg === "RS256" ? cryptoVerify("sha256", data, key, sig)
    : header.alg === "ES256" ? cryptoVerify("sha256", data, { key, dsaEncoding: "ieee-p1363" }, sig)
    : false;
  if (!ok) throw new Error("ChatGPT's identity token signature did not verify.");
  const aud = claims.aud;
  const now = Math.floor(Date.now() / 1000);
  if (claims.iss !== want.issuer) throw new Error("ChatGPT's identity token has the wrong issuer.");
  if (!(aud === want.audience || (Array.isArray(aud) && aud.includes(want.audience)))) throw new Error("ChatGPT's identity token was issued for a different app.");
  if (typeof claims.exp !== "number" || claims.exp < now - 60) throw new Error("ChatGPT's identity token has expired. Please sign in again.");
  if (claims.nonce !== want.nonce) throw new Error("ChatGPT's identity token doesn't match this sign-in attempt.");
  if (typeof claims.sub !== "string" || !claims.sub) throw new Error("ChatGPT's identity token has no account id.");
  return claims;
}

/** Test hook: forget cached signing keys. */
export function resetJwksCache() { jwksCache = null; }
