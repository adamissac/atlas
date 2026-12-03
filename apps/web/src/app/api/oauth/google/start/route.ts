import { createHash } from "node:crypto";
import { config, db, googleAuthUrl, randomToken } from "@atlas/core";
import { apiSession } from "@/lib/session";

/** Begin Google OAuth (authorization code + PKCE + state). */
export async function GET() {
  const s = await apiSession();
  if (!s) return Response.redirect(`${config.appUrl}/login`);
  if (!config.googleClientId || !config.googleClientSecret) {
    return Response.redirect(`${config.appUrl}/integrations?error=${encodeURIComponent("Google OAuth client is not configured (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET). See SETUP.md.")}`);
  }
  const state = randomToken(24);
  const verifier = randomToken(48);
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  await db()`delete from oauth_states where created_at < now() - interval '1 hour'`;
  await db()`insert into oauth_states (state, workspace_id, user_id, provider, code_verifier) values (${state}, ${s.workspaceId}, ${s.userId}, 'google', ${verifier})`;
  return Response.redirect(googleAuthUrl(state, challenge, `${config.appUrl}/api/oauth/google/callback`));
}
