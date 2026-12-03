import Link from "next/link";
import { forgotPasswordAction } from "@/app/auth-actions";
import { ActionForm, Submit } from "@/components/action-form";
import { Card, Field, Input } from "@/components/ui";

export const metadata = { title: "Reset password" };

export default function ForgotPasswordPage() {
  return (
    <Card className="space-y-4 p-5">
      <h1 className="text-base font-semibold">Reset your password</h1>
      <ActionForm action={forgotPasswordAction} className="space-y-3">
        <Field label="Email"><Input name="email" type="email" autoComplete="email" required autoFocus /></Field>
        <Submit className="w-full">Send reset link</Submit>
      </ActionForm>
      <Link href="/login" className="block text-xs text-muted hover:text-fg">← Back to sign in</Link>
    </Card>
  );
}
