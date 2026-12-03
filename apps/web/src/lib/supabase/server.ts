import "server-only";
import { createServerClient } from "@supabase/ssr";
import { createClient as createAdminClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { config } from "@atlas/core";

/** Supabase client bound to the visitor's auth cookies (server components, actions, route handlers). */
export async function supabaseServer() {
  const jar = await cookies();
  return createServerClient(config.supabaseUrl, config.supabasePublishableKey, {
    cookies: {
      getAll: () => jar.getAll(),
      setAll: (list) => {
        try { for (const { name, value, options } of list) jar.set(name, value, options); }
        catch { /* server component: the proxy refreshes cookies instead */ }
      },
    },
  });
}

/** Admin client (server only): deleting auth users. Requires SUPABASE_SECRET_KEY. */
export function supabaseAdmin() {
  if (!config.supabaseServiceKey) throw new Error("SUPABASE_SECRET_KEY is not configured on the server.");
  return createAdminClient(config.supabaseUrl, config.supabaseServiceKey, { auth: { persistSession: false, autoRefreshToken: false } });
}
