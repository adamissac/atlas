import { config, db, enqueue, exchangeGoogleCode, GmailProvider, redact, saveGmailAccount, GMAIL_SCOPES } from "@atlas/core";
import { apiSession } from "@/lib/session";

const back = (q: string) => Response.redirect(`${config.appUrl}/integrations?${q}`);

export async function GET(req: Request) {
  const s = await apiSession();
  if (!s) return Response.redirect(`${config.appUrl}/login`);
  const url = new URL(req.url);
  const err = url.searchParams.get("error");
  if (err) return back(`error=${encodeURIComponent(`Google authorization was not completed: ${err}`)}`);
  const state = url.searchParams.get("state") ?? "";
  const [st] = await db()`delete from oauth_states where state = ${state} and provider = 'google' and created_at > now() - interval '15 minutes' returning *`;
  if (!st || st.workspace_id !== s.workspaceId || st.user_id !== s.userId) return back(`error=${encodeURIComponent("OAuth state mismatch — please try again.")}`);
  try {
    const tokens = await exchangeGoogleCode(url.searchParams.get("code") ?? "", st.code_verifier, `${config.appUrl}/api/oauth/google/callback`);
    const granted = (tokens.scope ?? "").split(" ");
    const missing = GMAIL_SCOPES.filter((sc) => sc.startsWith("https://") && !granted.includes(sc));
    if (missing.length) return back(`error=${encodeURIComponent(`Required Gmail permissions were not granted: ${missing.map((m) => m.split("/").pop()).join(", ")}. Reconnect and allow all requested permissions.`)}`);
    // Real verification: call Gmail with the new token before marking the account connected.
    const profile = await new GmailProvider(async () => tokens.access_token).getProfile();
    const { id_token: _ignored, ...store } = tokens as typeof tokens & { id_token?: string };
    void _ignored;
    const accountId = await saveGmailAccount(db(), s.workspaceId, profile.email, store);
    await enqueue(db(), { workspaceId: s.workspaceId, type: "mail.sync", payload: { accountId }, priority: 5 });
    return back(`ok=${encodeURIComponent(`Gmail connected and verified: ${profile.email}`)}`);
  } catch (e) {
    return back(`error=${encodeURIComponent(redact((e as Error).message))}`);
  }
}
