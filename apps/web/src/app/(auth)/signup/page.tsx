import Link from "next/link";
import { redirect } from "next/navigation";
import { googleSignInAction, signUpAction } from "@/app/auth-actions";
import { ActionForm, Submit } from "@/components/action-form";
import { Button, Card, Field, Input } from "@/components/ui";
import { getSession } from "@/lib/session";

export const metadata = { title: "Create account" };

export default async function SignupPage() {
  if (await getSession()) redirect("/");
  return (
    <Card className="space-y-4 p-5">
      <div>
        <h1 className="text-base font-semibold">Create your account</h1>
        <p className="mt-1 text-xs text-muted">You get your own private workspace. Already have an account? <Link href="/login" className="text-accent hover:underline">Sign in</Link></p>
      </div>
      <form action={googleSignInAction}><Button type="submit" className="w-full">Continue with Google</Button></form>
      <ActionForm action={signUpAction} className="space-y-3" resetOnSuccess>
        <Field label="Name"><Input name="name" autoComplete="name" /></Field>
        <Field label="Email"><Input name="email" type="email" autoComplete="email" required /></Field>
        <Field label="Password" hint="At least 10 characters."><Input name="password" type="password" autoComplete="new-password" minLength={10} required /></Field>
        <Submit className="w-full">Create account</Submit>
      </ActionForm>
      <p className="text-[11px] text-muted">By creating an account you agree to the <Link href="/terms" className="underline">terms</Link> and <Link href="/privacy" className="underline">privacy policy</Link>.</p>
    </Card>
  );
}
