import { config, db, googleClientInfo, redact, startGmailConnect } from "@atlas/core";
import { apiSession } from "@/lib/session";

/** Begin Google OAuth (authorization code + PKCE + state). ?reconnect=<email> reconnects that mailbox only. */
export async function GET(req: Request) {
  const s = await apiSession();
  if (!s) return Response.redirect(`${config.appUrl}/login`);
  const url = new URL(req.url);
  if (config.isHosted && (await googleClientInfo(db(), s.workspaceId))?.kind === "installed") {
    return Response.redirect(`${config.appUrl}/integrations?error=${encodeURIComponent("Connect Gmail from Atlas on your Mac (localhost:3000).")}`);
  }
  try {
    const to = await startGmailConnect(db(), {
      workspaceId: s.workspaceId, userId: s.userId, port: url.port || new URL(config.appUrl).port || "80", reconnect: url.searchParams.get("reconnect") ?? undefined,
    });
    return Response.redirect(to);
  } catch (e) {
    return Response.redirect(`${config.appUrl}/integrations?error=${encodeURIComponent(redact((e as Error).message))}`);
  }
}
