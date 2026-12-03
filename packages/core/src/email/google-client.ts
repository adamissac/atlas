import { config } from "../config";
import type { Db } from "../db/client";
import { emitEvent } from "../domain/events";
import { decrypt, encrypt } from "../security/crypto";

/**
 * The Google OAuth client a workspace uses for Gmail. Each person creates their own in their own Google Cloud project
 * and imports the downloaded JSON in Integrations (stored encrypted). GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET in .env
 * still work as a fallback. Atlas never ships a client of its own.
 */
export interface GoogleClient {
  clientId: string;
  clientSecret: string;
  kind: "installed" | "web";
  source: "imported" | "env";
  projectId?: string | null;
}

export const GOOGLE_CALLBACK_PATH = "/api/oauth/google/callback";

/** Desktop-app clients use a loopback redirect (any port, nothing to register); web clients need the registered URL. */
export function googleRedirectUri(c: Pick<GoogleClient, "kind">, port: number | string) {
  return c.kind === "installed" ? `http://127.0.0.1:${port}${GOOGLE_CALLBACK_PATH}` : `${config.appUrl}${GOOGLE_CALLBACK_PATH}`;
}

export function parseGoogleClientJson(text: string) {
  let j: Record<string, Record<string, unknown>>;
  try { j = JSON.parse(text); } catch { throw new Error("That isn't the JSON file from Google Cloud. Download it again from Credentials → your OAuth client → Download JSON."); }
  const kind = j.installed ? "installed" : j.web ? "web" : null;
  if (!kind) throw new Error("This JSON isn't an OAuth client. In Google Cloud choose Create credentials → OAuth client ID → Desktop app, then download it.");
  const c = j[kind];
  const clientId = String(c.client_id ?? "");
  const clientSecret = String(c.client_secret ?? "");
  if (!/^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/.test(clientId)) throw new Error("The file has no valid Google client ID.");
  if (!clientSecret) throw new Error("The file has no client secret. Download the JSON right after creating the client.");
  const redirects = Array.isArray(c.redirect_uris) ? (c.redirect_uris as string[]) : [];
  return { kind: kind as "installed" | "web", clientId, clientSecret, projectId: typeof c.project_id === "string" ? c.project_id : null, redirects };
}

export async function importGoogleClient(sql: Db, workspaceId: string, text: string) {
  const c = parseGoogleClientJson(text);
  if (c.kind === "web" && !c.redirects.includes(googleRedirectUri(c, 0))) {
    throw new Error(`This is a Web application client, and it doesn't list ${googleRedirectUri(c, 0)} as an authorized redirect URI. Easiest: create a Desktop app client instead. Or add that URI in Google Cloud and download the JSON again.`);
  }
  await sql`insert into oauth_clients (workspace_id, provider, kind, client_id, encrypted_secret, project_id)
    values (${workspaceId}, 'google', ${c.kind}, ${c.clientId}, ${encrypt(c.clientSecret)}, ${c.projectId})
    on conflict (workspace_id, provider) do update set kind = excluded.kind, client_id = excluded.client_id,
      encrypted_secret = excluded.encrypted_secret, project_id = excluded.project_id, created_at = now()`;
  await emitEvent(sql, { workspaceId, type: "integration.connected", message: `Google OAuth client imported${c.projectId ? ` (project ${c.projectId})` : ""}` });
  return { kind: c.kind, projectId: c.projectId };
}

export async function getGoogleClient(sql: Db, workspaceId: string): Promise<GoogleClient | null> {
  const [r] = await sql`select kind, client_id, encrypted_secret, project_id from oauth_clients where workspace_id = ${workspaceId} and provider = 'google'`;
  if (r) return { clientId: r.client_id, clientSecret: decrypt(r.encrypted_secret), kind: r.kind, source: "imported", projectId: r.project_id };
  if (config.googleClientId && config.googleClientSecret) return { clientId: config.googleClientId, clientSecret: config.googleClientSecret, kind: "web", source: "env" };
  return null;
}

/** What the UI may show about the client (never the secret). */
export async function googleClientInfo(sql: Db, workspaceId: string) {
  const c = await getGoogleClient(sql, workspaceId);
  return c ? { kind: c.kind, source: c.source, projectId: c.projectId ?? null, clientIdTail: c.clientId.split("-")[0].slice(-4) } : null;
}

export async function removeGoogleClient(sql: Db, workspaceId: string) {
  await sql`delete from oauth_clients where workspace_id = ${workspaceId} and provider = 'google'`;
}
