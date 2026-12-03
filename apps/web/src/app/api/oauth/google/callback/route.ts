import { config, db, finishGmailConnect, redact } from "@atlas/core";

const back = (q: string) => Response.redirect(`${config.appUrl}/integrations?${q}`);

export async function GET(req: Request) {
  try {
    const r = await finishGmailConnect(db(), new URL(req.url).searchParams);
    return back(`ok=${encodeURIComponent(`Gmail connected and verified: ${r.email}`)}`);
  } catch (e) {
    return back(`error=${encodeURIComponent(redact((e as Error).message))}`);
  }
}
