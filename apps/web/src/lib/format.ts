import type { Tone } from "@/components/ui";

export function ago(d: Date | string | null | undefined) {
  if (!d) return "—";
  const s = Math.round((Date.now() - new Date(d).getTime()) / 1000);
  if (s < 0) return `in ${dur(-s)}`;
  if (s < 45) return "just now";
  return `${dur(s)} ago`;
}
function dur(s: number) {
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))}m`;
  if (s < 86400) return `${Math.round(s / 3600)}h`;
  return `${Math.round(s / 86400)}d`;
}
export function date(d: Date | string | null | undefined) {
  if (!d) return "—";
  return new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric", year: new Date(d).getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
}
export function dateTime(d: Date | string | null | undefined) {
  if (!d) return "—";
  return new Date(d).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}
export const label = (s: string | null | undefined) => (s ? s.replace(/[_.]/g, " ").replace(/^\w/, (c) => c.toUpperCase()) : "—");
export const bytes = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1048576).toFixed(1)} MB`);
export const usd = (n: number | null | undefined) => (n === null || n === undefined ? "—" : Number(n) === 0 ? "$0.00" : `$${Number(n).toFixed(Number(n) < 1 ? 4 : 2)}`);

export function statusTone(s: string | null | undefined): Tone {
  switch (s) {
    case "active": case "running": case "connected": case "sent": case "succeeded": case "approved": case "verified": case "replied": case "qualified":
      return "ok";
    case "paused": case "pending_approval": case "queued": case "uncertain": case "partially_verified": case "reauth_required": case "existing_relationship": case "drafted":
      return "warn";
    case "failed": case "error": case "rejected": case "declined": case "do_not_contact": case "unverified":
      return "err";
    case "completed":
      return "accent";
    default:
      return "neutral";
  }
}
export function severityTone(s: string): Tone {
  return s === "error" ? "err" : s === "warning" ? "warn" : s === "debug" ? "neutral" : "accent";
}
export function host(u: string) {
  try { return new URL(u).hostname; } catch { return u; }
}
