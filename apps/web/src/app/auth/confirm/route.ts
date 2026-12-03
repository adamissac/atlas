import type { EmailOtpType } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";
import { config } from "@atlas/core";
import { supabaseServer } from "@/lib/supabase/server";

/**
 * Where Supabase sends people back after Google sign-in, sign-up confirmation, email sign-in links and password
 * resets. Exchanges the one-time code (PKCE) or verifies the email token, which sets the session cookie.
 */
export async function GET(req: NextRequest) {
  const u = req.nextUrl;
  const raw = u.searchParams.get("next") ?? "/";
  const next = /^\/(?!\/)/.test(raw) ? raw : "/";
  const fail = (m: string) => NextResponse.redirect(`${config.appUrl}/login?error=${encodeURIComponent(m)}`);
  if (u.searchParams.get("error")) return fail(u.searchParams.get("error_description") ?? "Sign-in was cancelled.");
  const supabase = await supabaseServer();
  const code = u.searchParams.get("code");
  const tokenHash = u.searchParams.get("token_hash");
  const type = u.searchParams.get("type") as EmailOtpType | null;
  const { error } = code
    ? await supabase.auth.exchangeCodeForSession(code)
    : tokenHash && type
      ? await supabase.auth.verifyOtp({ token_hash: tokenHash, type })
      : { error: { message: "This link is incomplete." } };
  if (error) return fail(/expired|invalid/i.test(error.message) ? "This link has expired or was already used. Request a new one." : error.message);
  return NextResponse.redirect(`${config.appUrl}${type === "recovery" ? "/reset-password" : next}`);
}
