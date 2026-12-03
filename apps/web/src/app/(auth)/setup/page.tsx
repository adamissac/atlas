import { redirect } from "next/navigation";
import { config, db, isSetupComplete } from "@atlas/core";
import { setupAction } from "@/app/actions";
import { ActionForm, Submit } from "@/components/action-form";
import { Card, Field, Input } from "@/components/ui";

export const metadata = { title: "Set up" };

export default async function SetupPage() {
  if (await isSetupComplete(db())) redirect("/login");
  return (
    <Card className="p-5">
      <h1 className="text-base font-semibold">Create your workspace</h1>
      <p className="mt-1 mb-4 text-xs text-muted">Creates your account. You only do this once.</p>
      <ActionForm action={setupAction} className="space-y-3">
        {(config.setupToken || config.isHosted) && <Field label="Setup code" hint="The ATLAS_SETUP_TOKEN value from your server settings."><Input name="setupToken" type="password" autoComplete="off" required /></Field>}
        <Field label="Your name"><Input name="name" autoComplete="name" required /></Field>
        <Field label="Email (used to sign in)"><Input name="email" type="email" autoComplete="email" required /></Field>
        <Field label="Password" hint="At least 10 characters."><Input name="password" type="password" minLength={10} autoComplete="new-password" required /></Field>
        <Field label="Confirm password"><Input name="confirm" type="password" minLength={10} autoComplete="new-password" required /></Field>
        <Field label="Workspace name"><Input name="workspace" placeholder="My workspace" /></Field>
        <Submit className="w-full">Create workspace</Submit>
      </ActionForm>
    </Card>
  );
}
