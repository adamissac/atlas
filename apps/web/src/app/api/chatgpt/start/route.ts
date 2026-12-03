import { config, db, startChatGPTSignIn } from "@atlas/core";
import { apiSession } from "@/lib/session";

/** Begin "Continue with ChatGPT" (Sign in with ChatGPT for local apps). ?fresh=1 registers a different ChatGPT account. */
export async function GET(req: Request) {
  const s = await apiSession();
  if (!s) return Response.redirect(`${config.appUrl}/login`);
  const url = new URL(req.url);
  const port = url.port || new URL(config.appUrl).port || "80";
  const to = await startChatGPTSignIn(db(), { workspaceId: s.workspaceId, userId: s.userId, port, fresh: url.searchParams.get("fresh") === "1" });
  return Response.redirect(to);
}
