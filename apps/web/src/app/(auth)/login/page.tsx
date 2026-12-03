import { redirect } from "next/navigation";
import { db, isSetupComplete } from "@atlas/core";
import { loginAction } from "@/app/actions";
import { ActionForm, Submit } from "@/components/action-form";
import { Card, Field, Input } from "@/components/ui";
import { getSession } from "@/lib/session";

export const metadata = { title: "Sign in" };

export default async function LoginPage() {
  if (!(await isSetupComplete(db()))) redirect("/setup");
  if (await getSession()) redirect("/");
  return (
    <Card className="p-5">
      <h1 className="text-base font-semibold">Sign in</h1>
      <p className="mt-1 mb-4 text-xs text-muted">Your workspace is private to this installation.</p>
      <ActionForm action={loginAction} className="space-y-3">
        <Field label="Email"><Input name="email" type="email" autoComplete="email" required autoFocus /></Field>
        <Field label="Password"><Input name="password" type="password" autoComplete="current-password" required /></Field>
        <Submit className="w-full">Sign in</Submit>
      </ActionForm>
    </Card>
  );
}
