import { config, db, finishChatGPTSignIn, redact } from "@atlas/core";

/**
 * Sign in with ChatGPT returns here (OpenAI requires http://127.0.0.1:<port>/auth/callback exactly).
 * The browser may hold the Atlas session cookie for "localhost" rather than "127.0.0.1", so the attempt is identified
 * by its single-use, random `state` (stored with the workspace and user that started it), not by the cookie.
 */
export async function GET(req: Request) {
  const back = (q: string) => Response.redirect(`${config.appUrl}/integrations?${q}`);
  try {
    const r = await finishChatGPTSignIn(db(), new URL(req.url).searchParams);
    return back(r.planEnabled ? `ok=${encodeURIComponent(`Signed in with ChatGPT${r.email ? ` as ${r.email}` : ""}.`)}` : `error=${encodeURIComponent("Signed in, but ChatGPT plan use wasn't allowed. Click Continue with ChatGPT and allow it.")}`);
  } catch (e) {
    return back(`error=${encodeURIComponent(redact((e as Error).message))}`);
  }
}
