import { config, db, startChatGPTSignIn } from "@atlas/core";
import { apiSession } from "@/lib/session";

/** Begin "Continue with ChatGPT" (Sign in with ChatGPT for local apps). ?fresh=1 registers a different ChatGPT account. */
export async function GET(req: Request) {
  const s = await apiSession();
  if (!s) return Response.redirect(`${config.appUrl}/login`);
  // Sign in with ChatGPT redirects to 127.0.0.1, so it only works from Atlas on the Mac.
  if (config.isHosted) return Response.redirect(`${config.appUrl}/integrations?error=${encodeURIComponent("Sign in to ChatGPT from Atlas on your Mac (localhost:3000).")}`);
  const url = new URL(req.url);
  const port = url.port || new URL(config.appUrl).port || "80";
  const to = await startChatGPTSignIn(db(), { workspaceId: s.workspaceId, userId: s.userId, port, fresh: url.searchParams.get("fresh") === "1" });
  return Response.redirect(to);
}
