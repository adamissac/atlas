import Link from "next/link";
import { redirect } from "next/navigation";
import { googleSignInAction, magicLinkAction, signInAction } from "@/app/auth-actions";
import { ActionForm, Submit } from "@/components/action-form";
import { Button, Card, Field, Input, Notice } from "@/components/ui";
import { getSession } from "@/lib/session";

export const metadata = { title: "Sign in" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string; error?: string; deleted?: string }> }) {
  const sp = await searchParams;
  if (await getSession()) redirect("/");
  const next = sp.next ?? "/";
  return (
    <Card className="space-y-4 p-5">
      <div>
        <h1 className="text-base font-semibold">Sign in</h1>
        <p className="mt-1 text-xs text-muted">New here? <Link href="/signup" className="text-accent hover:underline">Create an account</Link></p>
      </div>
      {sp.error && <Notice tone="err" title="Couldn't sign you in">{sp.error}</Notice>}
      {sp.deleted && <Notice tone="neutral" title="Account deleted">Your account and its data were deleted.</Notice>}
      <form action={googleSignInAction}>
        <input type="hidden" name="next" value={next} />
        <Button type="submit" className="w-full">Continue with Google</Button>
      </form>
      <ActionForm action={signInAction} hidden={{ next }} className="space-y-3">
        <Field label="Email"><Input name="email" type="email" autoComplete="email" required autoFocus /></Field>
        <Field label="Password"><Input name="password" type="password" autoComplete="current-password" required /></Field>
        <Submit className="w-full">Sign in</Submit>
      </ActionForm>
      <div className="flex justify-between text-xs">
        <Link href="/forgot-password" className="text-muted hover:text-fg">Forgot password?</Link>
      </div>
      <details className="text-xs">
        <summary className="cursor-pointer text-muted hover:text-fg">Email me a sign-in link instead</summary>
        <ActionForm action={magicLinkAction} hidden={{ next }} className="mt-2 space-y-2">
          <Input name="email" type="email" autoComplete="email" placeholder="you@example.com" required />
          <Submit variant="secondary" className="w-full">Send link</Submit>
        </ActionForm>
      </details>
    </Card>
  );
}
