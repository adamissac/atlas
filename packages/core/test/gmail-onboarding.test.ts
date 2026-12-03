import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Sql } from "../src/db/client";
import { freshDb } from "./helpers";
import { createOwner } from "../src/domain/auth";
import { getGoogleClient, googleClientInfo, importGoogleClient, parseGoogleClientJson, removeGoogleClient } from "../src/email/google-client";
import { finishGmailConnect, startGmailConnect } from "../src/email/gmail-connect";
import { getEmailAccount, providerFor } from "../src/email/accounts";
import { decrypt, encrypt } from "../src/security/crypto";

let sql: Sql;
let ws: string;
let user: string;
let otherWs: string;

const desktop = (id = "1234567890-abcdefg.apps.googleusercontent.com", secret = "GOCSPX-test-secret-value") =>
  JSON.stringify({ installed: { client_id: id, client_secret: secret, project_id: "atlas-test-123", auth_uri: "https://accounts.google.com/o/oauth2/auth", redirect_uris: ["http://localhost"] } });
const webClient = (redirects: string[]) =>
  JSON.stringify({ web: { client_id: "999-webclient.apps.googleusercontent.com", client_secret: "GOCSPX-web", redirect_uris: redirects } });
const FULL = "openid email https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.compose";

/** Fake Google token endpoint; records requests. */
const tokenCalls: { auth: string | null; form: Record<string, string> }[] = [];
function mockGoogle(scope = FULL) {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    if (url === "https://oauth2.googleapis.com/token") {
      tokenCalls.push({ auth: new Headers(init?.headers).get("authorization"), form: Object.fromEntries(new URLSearchParams(String(init?.body))) });
      return new Response(JSON.stringify({ access_token: "ya29.test", refresh_token: "1//refresh", expires_in: 3600, scope }), { status: 200 });
    }
    if (url.startsWith("https://oauth2.googleapis.com/revoke")) return new Response("", { status: 200 });
    throw new Error(`unexpected fetch ${url}`);
  });
}
const profileAs = (email: string) => async () => ({ email });

beforeAll(async () => {
  sql = await freshDb();
  // Empty (not deleted) so the repo's .env can't supply a fallback client during the test.
  process.env.GOOGLE_CLIENT_ID = "";
  process.env.GOOGLE_CLIENT_SECRET = "";
  ({ userId: user, workspaceId: ws } = await createOwner(sql, { email: "owner@example.com", password: "correct horse battery", name: "Owner" }));
  const [w] = await sql`insert into workspaces (name) values ('Someone else') returning id`;
  otherWs = w.id;
});
afterEach(() => { vi.restoreAllMocks(); tokenCalls.length = 0; });
afterAll(async () => { await sql.end(); });

describe("Google OAuth client import (no .env editing)", () => {
  it("reads Desktop and Web client files and rejects anything else", () => {
    expect(parseGoogleClientJson(desktop())).toMatchObject({ kind: "installed", clientId: "1234567890-abcdefg.apps.googleusercontent.com", projectId: "atlas-test-123" });
    expect(parseGoogleClientJson(webClient([])).kind).toBe("web");
    expect(() => parseGoogleClientJson("not json")).toThrow(/isn't the JSON file/);
    expect(() => parseGoogleClientJson(JSON.stringify({ type: "service_account" }))).toThrow(/isn't an OAuth client/);
    expect(() => parseGoogleClientJson(JSON.stringify({ installed: { client_id: "1-a.apps.googleusercontent.com" } }))).toThrow(/no client secret/);
    expect(() => parseGoogleClientJson(JSON.stringify({ installed: { client_id: "evil.example.com", client_secret: "x" } }))).toThrow(/no valid Google client ID/);
  });

  it("a Web client must already allow Atlas's redirect URL", async () => {
    await expect(importGoogleClient(sql, ws, webClient(["https://example.com/cb"]))).rejects.toThrow(/Desktop app client instead/);
    await importGoogleClient(sql, ws, webClient(["http://localhost:3000/api/oauth/google/callback"]));
    expect((await getGoogleClient(sql, ws))?.kind).toBe("web");
  });

  it("stores the secret encrypted, per workspace, and never exposes it to the UI", async () => {
    await importGoogleClient(sql, ws, desktop());
    const [row] = await sql`select * from oauth_clients where workspace_id = ${ws}`;
    expect(row.encrypted_secret).toMatch(/^v1\./);
    expect(JSON.stringify(row)).not.toContain("GOCSPX-test-secret-value");
    expect(await getGoogleClient(sql, ws)).toMatchObject({ clientSecret: "GOCSPX-test-secret-value", source: "imported", kind: "installed" });
    expect(JSON.stringify(await googleClientInfo(sql, ws))).not.toContain("GOCSPX");
    expect(await getGoogleClient(sql, otherWs)).toBeNull(); // another installation/workspace never sees it
  });
});

describe("Connect Gmail with an imported Desktop client", () => {
  it("uses the imported client, a 127.0.0.1 loopback redirect and PKCE", async () => {
    await importGoogleClient(sql, ws, desktop());
    const u = new URL(await startGmailConnect(sql, { workspaceId: ws, userId: user, port: 3000 }));
    expect(u.origin + u.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(u.searchParams.get("client_id")).toBe("1234567890-abcdefg.apps.googleusercontent.com");
    expect(u.searchParams.get("redirect_uri")).toBe("http://127.0.0.1:3000/api/oauth/google/callback");
    expect(u.searchParams.get("code_challenge_method")).toBe("S256");
    expect(u.searchParams.get("access_type")).toBe("offline");
    expect(u.searchParams.has("client_secret")).toBe(false);
    await expect(startGmailConnect(sql, { workspaceId: otherWs, userId: user, port: 3000 })).rejects.toThrow(/Add your Google OAuth client first/);
  });

  it("connects the verified mailbox, remembers which client issued its tokens, and the link works once", async () => {
    await importGoogleClient(sql, ws, desktop());
    mockGoogle();
    const state = new URL(await startGmailConnect(sql, { workspaceId: ws, userId: user, port: 3000 })).searchParams.get("state")!;
    const params = new URLSearchParams({ state, code: "4/abc" });
    const r = await finishGmailConnect(sql, params, profileAs("tester@example.com"));
    expect(r).toMatchObject({ workspaceId: ws, email: "tester@example.com" });
    expect(tokenCalls[0].form).toMatchObject({ grant_type: "authorization_code", code: "4/abc", redirect_uri: "http://127.0.0.1:3000/api/oauth/google/callback" });
    expect(tokenCalls[0].form.code_verifier).toBeTruthy();
    expect(tokenCalls[0].form.client_secret).toBeUndefined(); // sent as HTTP Basic, not in the body
    expect(Buffer.from(tokenCalls[0].auth!.replace("Basic ", ""), "base64").toString()).toContain("1234567890-abcdefg.apps.googleusercontent.com:");
    const a = await getEmailAccount(sql, ws, r.accountId);
    expect(JSON.parse(decrypt(a.encrypted_tokens!)).client_id).toBe("1234567890-abcdefg.apps.googleusercontent.com");
    await expect(finishGmailConnect(sql, params, profileAs("tester@example.com"))).rejects.toThrow(/expired or was already used/);
  });

  it("refuses a sign-in with missing permissions, a declined consent, or the wrong mailbox on reconnect", async () => {
    await importGoogleClient(sql, ws, desktop());
    const start = async (reconnect?: string) => new URL(await startGmailConnect(sql, { workspaceId: ws, userId: user, port: 3000, reconnect })).searchParams;
    const before = (await sql`select count(*)::int as n from email_accounts where workspace_id = ${ws}`)[0].n;

    mockGoogle("openid email https://www.googleapis.com/auth/gmail.readonly");
    await expect(finishGmailConnect(sql, new URLSearchParams({ state: (await start()).get("state")!, code: "c" }), profileAs("x@example.com"))).rejects.toThrow(/permissions not granted: gmail.compose/);

    await expect(finishGmailConnect(sql, new URLSearchParams({ state: (await start()).get("state")!, error: "access_denied" }), profileAs("x@example.com"))).rejects.toThrow(/wasn't granted/);

    vi.restoreAllMocks();
    mockGoogle();
    const p = await start("tester@example.com");
    expect(p.get("login_hint")).toBe("tester@example.com");
    await expect(finishGmailConnect(sql, new URLSearchParams({ state: p.get("state")!, code: "c" }), profileAs("someone.else@example.com"))).rejects.toThrow(/you were reconnecting tester@example.com/);
    expect((await sql`select count(*)::int as n from email_accounts where workspace_id = ${ws}`)[0].n).toBe(before);
  });

  it("a mailbox connected with one client asks to reconnect after the client is replaced or removed", async () => {
    const [a] = await sql`select * from email_accounts where workspace_id = ${ws} and email = 'tester@example.com'`;
    const t = JSON.parse(decrypt(a.encrypted_tokens));
    t.expires_at = Date.now(); // force a refresh
    await sql`update email_accounts set encrypted_tokens = ${encrypt(JSON.stringify(t))}, status = 'connected' where id = ${a.id}`;
    await importGoogleClient(sql, ws, desktop("5555555555-replaced.apps.googleusercontent.com"));
    mockGoogle();
    await expect(providerFor(sql, await getEmailAccount(sql, ws, a.id)).getProfile()).rejects.toThrow(/different Google OAuth client/);
    expect(tokenCalls).toHaveLength(0); // the old refresh token was never sent with the new client
    expect((await getEmailAccount(sql, ws, a.id)).status).toBe("reauth_required");

    await removeGoogleClient(sql, ws);
    await sql`update email_accounts set status = 'connected' where id = ${a.id}`;
    await expect(providerFor(sql, await getEmailAccount(sql, ws, a.id)).getProfile()).rejects.toThrow(/client was removed/);
    expect((await getEmailAccount(sql, ws, a.id)).status).toBe("reauth_required");
  });
});
