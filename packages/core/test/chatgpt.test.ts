import { generateKeyPairSync, sign as cryptoSign, type KeyObject } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Sql } from "../src/db/client";
import { freshDb } from "./helpers";
import { createOwner } from "../src/domain/auth";
import {
  agentHostId, chatGPTAccessToken, DYNAMIC_CLIENT, finishChatGPTSignIn, getChatGPTConnection, resetJwksCache, signOutChatGPT, startChatGPTSignIn,
  type AuthEndpoints,
} from "../src/ai/chatgpt-auth";
import { classify, CodexLocalProvider, resolveCodexAuth } from "../src/ai/codex";
import { chatGPTStatus } from "../src/ai/registry";

// Capture what Atlas hands to the Codex SDK instead of starting a real Codex process.
const codexCalls: { env: Record<string, string>; config: Record<string, unknown> }[] = [];
vi.mock("@openai/codex-sdk", () => ({
  Codex: class {
    constructor(o: { env: Record<string, string>; config: Record<string, unknown> }) { codexCalls.push(o); }
    startThread() {
      return {
        id: "thread-1",
        runStreamed: async () => ({
          events: (async function* () {
            yield { type: "thread.started", thread_id: "thread-1" };
            yield { type: "item.completed", item: { type: "agent_message", text: '{"ok":true}' } };
            yield { type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1, cached_input_tokens: 0, reasoning_output_tokens: 0 } };
          })(),
        }),
      };
    }
  },
}));

const EP: AuthEndpoints = {
  issuer: "https://auth.test", authorize: "https://auth.test/authorize", token: "https://auth.test/token",
  discovery: "https://auth.test/.well-known/openid-configuration", resource: "https://api.test/v1",
};
const ISSUED = "oaiapp_test123";
const FULL_SCOPE = "chatgpt.tokens.use.direct email offline_access openid profile resource.invoke";

let sql: Sql;
let ws: string;
let user: string;
let signing: KeyObject;
let jwk: Record<string, unknown>;

function idToken(claims: Record<string, unknown>, key = signing, kid = "k1") {
  const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const head = enc({ alg: "RS256", kid, typ: "JWT" });
  const body = enc({ iss: EP.issuer, aud: ISSUED, exp: Math.floor(Date.now() / 1000) + 600, iat: Math.floor(Date.now() / 1000), sub: "user-A", email: "tester@example.com", ...claims });
  return `${head}.${body}.${cryptoSign("sha256", Buffer.from(`${head}.${body}`), key).toString("base64url")}`;
}

/** A fake OpenAI auth server. `next` decides what the token endpoint returns. */
const server = {
  calls: [] as { url: string; form: Record<string, string> }[],
  token: (_form: Record<string, string>): { status: number; body: unknown } => ({ status: 500, body: {} }),
  revoke: 200,
};
const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input);
  const form = init?.body ? Object.fromEntries(new URLSearchParams(String(init.body))) : {};
  server.calls.push({ url, form });
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  if (url === EP.discovery) return json(200, { issuer: EP.issuer, jwks_uri: "https://auth.test/jwks", revocation_endpoint: "https://auth.test/revoke" });
  if (url === "https://auth.test/jwks") return json(200, { keys: [{ ...jwk, kid: "k1", alg: "RS256", use: "sig" }] });
  if (url === EP.token) { const r = server.token(form); return json(r.status, r.body); }
  if (url === "https://auth.test/revoke") return new Response("", { status: server.revoke });
  return json(404, {});
}) as typeof fetch;

/** Run start → fake browser approval → callback, returning the callback params. */
async function signIn(o: { fresh?: boolean; sub?: string; scope?: string; callbackClientId?: string | null; nonce?: string; tamper?: (p: URLSearchParams) => void } = {}) {
  const url = new URL(await startChatGPTSignIn(sql, { workspaceId: ws, userId: user, port: 3000, fresh: o.fresh }, EP));
  const nonce = o.nonce ?? url.searchParams.get("nonce")!;
  server.token = (form) => form.grant_type === "authorization_code" && form.code === "good-code"
    ? { status: 200, body: { access_token: "at-1", refresh_token: "rt-1", id_token: idToken({ nonce, sub: o.sub ?? "user-A" }), token_type: "Bearer", expires_in: 3600, scope: o.scope ?? FULL_SCOPE } }
    : { status: 400, body: { error: "invalid_grant" } };
  const cb = new URLSearchParams({ code: "good-code", state: url.searchParams.get("state")! });
  const cid = o.callbackClientId === undefined ? (url.searchParams.get("client_id") === DYNAMIC_CLIENT ? ISSUED : null) : o.callbackClientId;
  if (cid) cb.set("client_id", cid);
  o.tamper?.(cb);
  return { url, cb, finish: () => finishChatGPTSignIn(sql, cb, EP, fakeFetch) };
}

beforeAll(async () => {
  sql = await freshDb();
  ({ userId: user, workspaceId: ws } = await createOwner(sql, { email: "owner@example.com", password: "correct horse battery", name: "Owner" }));
  const kp = generateKeyPairSync("rsa", { modulusLength: 2048 });
  signing = kp.privateKey;
  jwk = kp.publicKey.export({ format: "jwk" }) as Record<string, unknown>;
});
afterAll(async () => { await sql.end(); });
beforeEach(async () => {
  resetJwksCache();
  server.calls = [];
  server.revoke = 200;
  await sql`delete from ai_connections where workspace_id = ${ws}`;
});

describe("Continue with ChatGPT (Sign in with ChatGPT)", () => {
  it("first sign-in registers Atlas with a stable host id, PKCE, state and nonce on a 127.0.0.1 callback", async () => {
    const { url } = await signIn();
    const p = url.searchParams;
    expect(p.get("client_id")).toBe(DYNAMIC_CLIENT);
    expect(p.get("agent_name_hint")).toBe("Atlas");
    expect(p.get("redirect_uri")).toBe("http://127.0.0.1:3000/auth/callback");
    expect(p.get("scope")).toBe("openid profile email offline_access resource.invoke chatgpt.tokens.use.direct");
    expect(p.get("resource")).toBe(EP.resource);
    expect(p.get("code_challenge_method")).toBe("S256");
    expect(p.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(p.get("state")).toBeTruthy();
    expect(p.get("nonce")).toBeTruthy();
    expect(p.get("ext_agent_host_id")).toMatch(/^urn:uuid:[0-9a-f-]{36}$/);
    expect(p.get("ext_agent_host_id")).toBe(await agentHostId(sql)); // same host id every time
    expect(p.has("id_token_hint")).toBe(false);
  });

  it("a completed sign-in stores the verified account with tokens encrypted, and the state can't be reused", async () => {
    const { cb, finish } = await signIn();
    const r = await finish();
    expect(r).toMatchObject({ workspaceId: ws, email: "tester@example.com", planEnabled: true });
    const exchange = server.calls.find((c) => c.url === EP.token)!.form;
    expect(exchange).toMatchObject({ grant_type: "authorization_code", client_id: ISSUED, redirect_uri: "http://127.0.0.1:3000/auth/callback", resource: EP.resource });
    expect(exchange.code_verifier).toHaveLength(64);
    expect(exchange.client_secret).toBeUndefined();
    const c = await getChatGPTConnection(sql, ws);
    expect(c).toMatchObject({ status: "connected", has_tokens: true, config: { email: "tester@example.com", subject: "user-A", client_id: ISSUED, plan_enabled: true } });
    const [raw] = await sql`select encrypted_secret, config::text as cfg from ai_connections where workspace_id = ${ws} and provider = 'chatgpt'`;
    expect(raw.encrypted_secret).toMatch(/^v1\./);
    expect(raw.encrypted_secret + raw.cfg).not.toContain("rt-1");
    expect(raw.encrypted_secret + raw.cfg).not.toContain("at-1");
    await expect(finishChatGPTSignIn(sql, cb, EP, fakeFetch)).rejects.toThrow(/expired or was already used/);
    expect((await chatGPTAccessToken(sql, ws, EP, fakeFetch)).token).toBe("at-1");
  });

  it("rejects forged or mismatched identity tokens and saves nothing", async () => {
    const other = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
    const cases: [string, Parameters<typeof signIn>[0], (s: typeof server) => void, RegExp][] = [
      ["wrong nonce", { nonce: "not-the-nonce" }, () => {}, /doesn't match this sign-in/],
      ["wrong key", {}, (s) => { const t = s.token; s.token = (f) => { const r = t(f); (r.body as { id_token: string }).id_token = idToken({ nonce: "x" }, other); return r; }; }, /signature did not verify/],
      ["wrong audience", {}, (s) => { const t = s.token; s.token = (f) => { const r = t(f); const n = JSON.parse(Buffer.from((r.body as { id_token: string }).id_token.split(".")[1], "base64url").toString()).nonce; (r.body as { id_token: string }).id_token = idToken({ nonce: n, aud: "oaiapp_someone_else" }); return r; }; }, /different app/],
      ["expired", {}, (s) => { const t = s.token; s.token = (f) => { const r = t(f); const n = JSON.parse(Buffer.from((r.body as { id_token: string }).id_token.split(".")[1], "base64url").toString()).nonce; (r.body as { id_token: string }).id_token = idToken({ nonce: n, exp: Math.floor(Date.now() / 1000) - 3600 }); return r; }; }, /expired/],
    ];
    for (const [, opts, mutate, err] of cases) {
      const a = await signIn(opts);
      mutate(server);
      await expect(a.finish()).rejects.toThrow(err);
    }
    expect(await getChatGPTConnection(sql, ws)).toBeNull();
  });

  it("handles a declined consent, a missing registration and an unknown state without exchanging a code", async () => {
    const denied = await signIn({ tamper: (p) => { p.delete("code"); p.set("error", "access_denied"); } });
    await expect(denied.finish()).rejects.toThrow(/didn't allow Atlas/);
    const noClient = await signIn({ callbackClientId: null });
    await expect(noClient.finish()).rejects.toThrow(/didn't finish registering/);
    await expect(finishChatGPTSignIn(sql, new URLSearchParams({ state: "made-up", code: "good-code" }), EP, fakeFetch)).rejects.toThrow(/expired or was already used/);
    expect(server.calls.filter((c) => c.url === EP.token)).toHaveLength(0);
    expect(await getChatGPTConnection(sql, ws)).toBeNull();
  });

  it("without plan permission the sign-in is kept but AI use is refused", async () => {
    await (await signIn({ scope: "openid profile email offline_access" })).finish();
    expect(await getChatGPTConnection(sql, ws)).toMatchObject({ status: "error", config: { plan_enabled: false } });
    await expect(chatGPTAccessToken(sql, ws, EP, fakeFetch)).rejects.toMatchObject({ kind: "auth" });
  });

  it("reconnecting reuses the issued client id, and a different account can't overwrite the connected one", async () => {
    await (await signIn()).finish();
    const again = await signIn();
    const p = again.url.searchParams;
    expect(p.get("client_id")).toBe(ISSUED);
    expect(p.has("agent_name_hint")).toBe(false);
    expect(p.get("login_hint")).toBe("tester@example.com");
    expect(p.get("id_token_hint")).toBeTruthy();

    const wrong = await signIn({ sub: "user-B" });
    await expect(wrong.finish()).rejects.toThrow(/different ChatGPT account/);
    const swapped = await signIn({ callbackClientId: "oaiapp_other" });
    await expect(swapped.finish()).rejects.toThrow(/different app registration/);
    expect((await getChatGPTConnection(sql, ws))?.config.subject).toBe("user-A");

    const fresh = await signIn({ fresh: true, sub: "user-B" });
    expect(fresh.url.searchParams.get("client_id")).toBe(DYNAMIC_CLIENT);
    await fresh.finish();
    expect((await getChatGPTConnection(sql, ws))?.config.subject).toBe("user-B");
  });

  it("refreshes once near expiry even with concurrent callers, and keeps the rotated refresh token", async () => {
    await (await signIn()).finish();
    await expireSoon();
    let refreshes = 0;
    server.token = (f) => {
      if (f.grant_type !== "refresh_token") return { status: 400, body: {} };
      refreshes++;
      expect(f).toMatchObject({ client_id: ISSUED, resource: EP.resource });
      expect(f.scope).toBeUndefined();
      return { status: 200, body: { access_token: `at-${refreshes + 1}`, refresh_token: `rt-${refreshes + 1}`, expires_in: 3600, scope: FULL_SCOPE } };
    };
    const got = await Promise.all([1, 2, 3].map(() => chatGPTAccessToken(sql, ws, EP, fakeFetch)));
    expect(refreshes).toBe(1);
    expect(new Set(got.map((g) => g.token))).toEqual(new Set(["at-2"]));
    await expireSoon();
    await chatGPTAccessToken(sql, ws, EP, fakeFetch);
    expect(server.calls.filter((c) => c.form.grant_type === "refresh_token").at(-1)!.form.refresh_token).toBe("rt-2");
  });

  it("a revoked refresh token clears the tokens and asks to sign in again; a server error keeps them", async () => {
    await (await signIn()).finish();
    await expireSoon();
    server.token = () => ({ status: 503, body: { error: "temporarily_unavailable" } });
    await expect(chatGPTAccessToken(sql, ws, EP, fakeFetch)).rejects.toMatchObject({ kind: "rate_limit" });
    expect(await getChatGPTConnection(sql, ws)).toMatchObject({ status: "connected", has_tokens: true });
    server.token = () => ({ status: 400, body: { error: "refresh_token_reused" } });
    await expect(chatGPTAccessToken(sql, ws, EP, fakeFetch)).rejects.toMatchObject({ kind: "auth" });
    expect(await getChatGPTConnection(sql, ws)).toMatchObject({ status: "error", has_tokens: false });
  });

  it("sign-out revokes the refresh token, clears tokens and keeps the registration for next time", async () => {
    await (await signIn()).finish();
    expect(await signOutChatGPT(sql, ws, EP, fakeFetch)).toEqual({ revoked: true });
    expect(server.calls.find((c) => c.url === "https://auth.test/revoke")!.form).toEqual({ token: "rt-1", token_type_hint: "refresh_token", client_id: ISSUED });
    expect(await getChatGPTConnection(sql, ws)).toMatchObject({ status: "disconnected", has_tokens: false, config: { client_id: ISSUED } });
    const next = await signIn();
    expect(next.url.searchParams.get("client_id")).toBe(ISSUED);
    expect(next.url.searchParams.has("id_token_hint")).toBe(false);
  });

  it("sign-out still clears local tokens when OpenAI can't confirm the revocation", async () => {
    await (await signIn()).finish();
    server.revoke = 500;
    expect(await signOutChatGPT(sql, ws, EP, fakeFetch)).toEqual({ revoked: false });
    expect(await getChatGPTConnection(sql, ws)).toMatchObject({ status: "disconnected", has_tokens: false });
  });
});

describe("Codex authentication (fails closed, never switches accounts)", () => {
  const cli = (authMode?: string, loggedIn = true) => async () => ({ installed: true, version: "codex 1", loggedIn, authMode, detail: "" });

  it("uses only the Codex CLI's ChatGPT sign-in when Atlas has no sign-in of its own", async () => {
    expect(await resolveCodexAuth(sql, ws, cli("ChatGPT"))).toEqual({ kind: "codex_cli", mode: "ChatGPT" });
    await expect(resolveCodexAuth(sql, ws, cli("API key"))).rejects.toThrow(/billed separately/);
    await expect(resolveCodexAuth(sql, ws, cli("unknown"))).rejects.toThrow(/couldn't confirm/);
    await expect(resolveCodexAuth(sql, ws, cli(undefined, false))).rejects.toMatchObject({ kind: "auth" });
  });

  it("a broken Atlas sign-in stops work instead of falling back to the CLI's account", async () => {
    await (await signIn()).finish();
    await expireSoon();
    server.token = () => ({ status: 400, body: { error: "invalid_grant" } });
    await chatGPTAccessToken(sql, ws, EP, fakeFetch).catch(() => {});
    const detect = vi.fn(cli("ChatGPT"));
    await expect(resolveCodexAuth(sql, ws, detect)).rejects.toMatchObject({ kind: "auth" });
    expect(detect).not.toHaveBeenCalled();
    expect(chatGPTStatus(await sql`select provider, status, config from ai_connections where workspace_id = ${ws}`)).toMatchObject({ status: "error", via: "chatgpt_signin" });
  });

  it("runs Codex with the ChatGPT-plan provider, the access token and its own Codex home", async () => {
    await (await signIn()).finish();
    codexCalls.length = 0;
    const out = await new CodexLocalProvider({ sql, workspaceId: ws }).execute({ instructions: "x", input: "y", schema: {}, schemaName: "t", webSearch: true, workdirKey: "p1" });
    expect(out.output).toEqual({ ok: true });
    const call = codexCalls[0];
    expect(call.env.ACCESS_TOKEN).toBe("at-1");
    expect(call.env.CODEX_HOME).toMatch(/codex-home$/);
    expect(call.env.DATABASE_URL).toBeUndefined();
    expect(call.env.ATLAS_ENCRYPTION_KEY).toBeUndefined();
    expect(call.config).toMatchObject({
      model_provider: "openai_chatgpt_plan",
      model_providers: { openai_chatgpt_plan: { base_url: "https://api.openai.com/v1", env_key: "ACCESS_TOKEN", wire_api: "responses", requires_openai_auth: false, supports_websockets: false } },
      features: { shell_tool: false },
    });
  });

  it("maps ChatGPT-plan errors to pauses without a made-up reset time", () => {
    const limit = classify("429 subscription_sharing_usage_limit_exceeded");
    expect(limit.kind).toBe("usage_limit");
    expect(limit.message).toContain("chatgpt.com/settings/usage");
    expect(limit.message).not.toMatch(/\d+ ?(min|hour)/);
    expect(classify("403 subscription_sharing_user_not_eligible").kind).toBe("auth");
    expect(classify("503 subscription_sharing_usage_unavailable").kind).toBe("rate_limit");
    expect(classify("401 subscription_sharing_invalid_user").kind).toBe("auth");
  });
});

async function expireSoon() {
  const { decrypt, encrypt } = await import("../src/security/crypto");
  const [c] = await sql`select encrypted_secret from ai_connections where workspace_id = ${ws} and provider = 'chatgpt'`;
  const s = JSON.parse(decrypt(c.encrypted_secret));
  s.expires_at = new Date(Date.now() + 60_000 * 5).toISOString();
  await sql`update ai_connections set encrypted_secret = ${encrypt(JSON.stringify(s))} where workspace_id = ${ws} and provider = 'chatgpt'`;
}
