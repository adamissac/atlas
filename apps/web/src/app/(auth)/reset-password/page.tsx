import { updatePasswordAction } from "@/app/auth-actions";
import { ActionForm, Submit } from "@/components/action-form";
import { Card, Field, Input } from "@/components/ui";
import { requireSession } from "@/lib/session";

export const metadata = { title: "Choose a new password" };

export default async function ResetPasswordPage() {
  const s = await requireSession(); // the reset link signs you in first
  return (
    <Card className="space-y-4 p-5">
      <h1 className="text-base font-semibold">Choose a new password</h1>
      <p className="text-xs text-muted">For {s.email}</p>
      <ActionForm action={updatePasswordAction} className="space-y-3">
        <Field label="New password" hint="At least 10 characters."><Input name="password" type="password" autoComplete="new-password" minLength={10} required autoFocus /></Field>
        <Field label="Confirm"><Input name="confirm" type="password" autoComplete="new-password" required /></Field>
        <Submit className="w-full">Save password</Submit>
      </ActionForm>
    </Card>
  );
}
