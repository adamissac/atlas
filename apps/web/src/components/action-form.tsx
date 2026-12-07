"use client";

import { useRouter } from "next/navigation";
import { useActionState, useEffect, useRef, type ReactNode } from "react";
import { useFormStatus } from "react-dom";
import type { ActionState } from "@/app/actions";
import { Button, cn } from "./ui";

type Action = (prev: ActionState, fd: FormData) => Promise<ActionState>;

/** Form bound to a server action, with inline success/error feedback. */
export function ActionForm({ action, children, className, hidden, resetOnSuccess, inlineStatus = true, confirm, id, next }: {
  action: Action; children: ReactNode; className?: string; hidden?: Record<string, string | number | undefined | null>;
  resetOnSuccess?: boolean; inlineStatus?: boolean; confirm?: string;
  /** Where to go once the action succeeded (e.g. the next email to review). */
  next?: string;
  /** Lets inputs elsewhere on the page belong to this form (their `form` attribute), e.g. a checkbox on each row of a list. */
  id?: string;
}) {
  const router = useRouter();
  // Navigating from the action itself, not an effect: the button that ran it is often gone once the page refreshes
  // (an approved email no longer shows Approve), and an unmounted form's effects never run.
  const [state, formAction] = useActionState(async (prev: ActionState, fd: FormData) => {
    const r = await action(prev, fd);
    if (r?.ok && next) router.push(next);
    return r;
  }, null);
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => { if (state?.ok && resetOnSuccess) ref.current?.reset(); }, [state, resetOnSuccess]);
  return (
    <form ref={ref} id={id} action={formAction} className={className} onSubmit={(e) => { if (confirm && !window.confirm(confirm)) e.preventDefault(); }}>
      {Object.entries(hidden ?? {}).map(([k, v]) => v !== undefined && v !== null && <input key={k} type="hidden" name={k} value={String(v)} />)}
      {children}
      {inlineStatus && <Status state={state} />}
    </form>
  );
}

function Status({ state }: { state: ActionState }) {
  if (!state) return null;
  return (
    <p key={state.at} role="status" className={cn("fade-in mt-2 text-xs", state.error ? "text-err" : "text-ok")}>
      {state.error ?? state.ok}
    </p>
  );
}

export function Submit({ children, variant = "primary", className, name, value, title, disabled }: { children: ReactNode; variant?: "primary" | "secondary" | "ghost" | "danger"; className?: string; name?: string; value?: string; title?: string; disabled?: boolean }) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" variant={variant} disabled={pending || disabled} className={className} name={name} value={value} title={title}>
      {pending ? "Working…" : children}
    </Button>
  );
}

/** Single-button action (e.g. Pause, Approve). */
export function ActionButton({ action, hidden, children, variant = "secondary", confirm, className, title, next }: {
  action: Action; hidden?: Record<string, string | number | undefined | null>; children: ReactNode; variant?: "primary" | "secondary" | "ghost" | "danger"; confirm?: string; className?: string; title?: string; next?: string;
}) {
  return (
    <ActionForm action={action} hidden={hidden} confirm={confirm} next={next} className={cn("inline-block", className)}>
      <Submit variant={variant} title={title}>{children}</Submit>
    </ActionForm>
  );
}
