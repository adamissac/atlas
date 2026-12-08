import { stopBadge } from "@atlas/core";
import { label, statusTone } from "@/lib/format";
import { Badge } from "./ui";

/** A project's status in one badge, the same on Home, Projects and the project itself. A paused project says why it stopped
 * when it wasn't the owner who paused it ("Nothing more found", "Usage limit", …). */
export function ProjectStatus({ status, run }: { status: string; run: { status: string | null; stop_reason: string | null; stop_type: string | null } }) {
  if (run.status === "running" || run.status === "queued") return <Badge tone={statusTone("running")}>Working</Badge>;
  if (status === "draft") return <Badge tone={statusTone("draft")}>Not started</Badge>;
  const why = stopBadge(status, run);
  if (why) return <Badge tone={why.tone === "neutral" ? "neutral" : why.tone}>{why.label}</Badge>;
  return <Badge tone={statusTone(status)}>{label(status)}</Badge>;
}
