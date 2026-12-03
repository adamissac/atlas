import { createHash } from "node:crypto";
import type { Db } from "../db/client";
import { randomToken, redact } from "../security/crypto";
import { enqueue } from "../workflow/queue";
import { saveGmailAccount } from "./accounts";
import { exchangeGoogleCode, GMAIL_SCOPES, GmailProvider, googleAuthUrl } from "./gmail";
import { getGoogleClient, googleRedirectUri } from "./google-client";

/** Begin connecting (or reconnecting) a Gmail account: authorization code + PKCE + state. */
export async function startGmailConnect(sql: Db, o: { workspaceId: string; userId: string; port: number | string; reconnect?: string }) {
  const client = await getGoogleClient(sql, o.workspaceId);
  if (!client) throw new Error("Add your Google OAuth client first (Integrations → Gmail → Set up).");
  const state = randomToken(24);
  const verifier = randomToken(48);
  const redirectUri = googleRedirectUri(client, o.port);
  await sql`delete from oauth_states where created_at < now() - interval '1 hour'`;
  await sql`insert into oauth_states (state, workspace_id, user_id, provider, code_verifier, meta)
    values (${state}, ${o.workspaceId}, ${o.userId}, 'google', ${verifier}, ${sql.json({ redirect_uri: redirectUri, client_id: client.clientId, reconnect: o.reconnect ?? null })})`;
  return googleAuthUrl(client, state, createHash("sha256").update(verifier).digest("base64url"), redirectUri, o.reconnect);
}

/**
 * Finish the Google callback. The attempt is identified by its single-use random state (bound to the workspace that
 * started it), because a loopback redirect to 127.0.0.1 may not carry the session cookie set for "localhost".
 */
export async function finishGmailConnect(sql: Db, params: URLSearchParams, verifyProfile: (token: string) => Promise<{ email: string }> = (token) => new GmailProvider(async () => token).getProfile()) {
  const [st] = await sql`delete from oauth_states where state = ${params.get("state") ?? ""} and provider = 'google' and created_at > now() - interval '15 minutes' returning *`;
  if (!st) throw new Error("This Google sign-in link expired or was already used. Click Connect Gmail again.");
  const meta = st.meta as { redirect_uri?: string; client_id?: string; reconnect?: string | null };
  const err = params.get("error");
  if (err) throw new Error(err === "access_denied" ? "Google access wasn't granted. Nothing was changed." : `Google sign-in was not completed (${err}).`);
  const client = await getGoogleClient(sql, st.workspace_id);
  if (!client || (meta.client_id && client.clientId !== meta.client_id)) throw new Error("The Google OAuth client changed during sign-in. Click Connect Gmail again.");
  const tokens = await exchangeGoogleCode(client, params.get("code") ?? "", st.code_verifier, meta.redirect_uri ?? googleRedirectUri(client, 3000));
  const granted = (tokens.scope ?? "").split(" ");
  const missing = GMAIL_SCOPES.filter((sc) => sc.startsWith("https://") && !granted.includes(sc));
  if (missing.length) {
    throw new Error(`Gmail permissions not granted: ${missing.map((m) => m.split("/").pop()).join(", ")}. Click Connect Gmail again and tick every box on Google's screen.`);
  }
  // Real verification: ask Gmail whose mailbox this is before saving anything.
  const profile = await verifyProfile(tokens.access_token);
  if (meta.reconnect && profile.email.toLowerCase() !== meta.reconnect.toLowerCase()) {
    throw new Error(`You signed in as ${profile.email}, but you were reconnecting ${meta.reconnect}. Nothing was changed; try again and pick ${meta.reconnect}.`);
  }
  const { id_token: _ignored, ...store } = tokens;
  void _ignored;
  const accountId = await saveGmailAccount(sql, st.workspace_id, profile.email, store);
  await enqueue(sql, { workspaceId: st.workspace_id, type: "mail.sync", payload: { accountId }, priority: 5 });
  return { workspaceId: st.workspace_id as string, email: profile.email, accountId, warnRefresh: !tokens.refresh_token ? redact("Google didn't return a refresh token") : null };
}
