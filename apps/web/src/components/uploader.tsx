"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Upload } from "lucide-react";
import { cn } from "./ui";

/** Uploads to the private library via /api/upload, then refreshes the server-rendered page. */
export function Uploader({ replace, label = "Upload files", compact, category }: { replace?: string; label?: string; compact?: boolean; category?: "resume" }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  async function go(files: FileList | null) {
    if (!files?.length) return;
    const fd = new FormData();
    [...files].forEach((f) => fd.append("file", f));
    if (replace) fd.append("replace", replace);
    if (category) fd.append("category", category);
    setBusy(true);
    setMsg(null);
    try {
      const r = await fetch("/api/upload", { method: "POST", body: fd });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? "Upload failed");
      const errs = (j.results as { name: string; error?: string }[]).filter((x) => x.error);
      setMsg(errs.length ? { ok: false, text: errs.map((e) => `${e.name}: ${e.error}`).join("; ") } : { ok: true, text: `Uploaded ${j.results.length} file(s)` });
      router.refresh();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }
  return (
    <div>
      <label className={cn("flex cursor-pointer items-center justify-center gap-2 rounded-md border border-dashed border-line text-xs text-muted hover:border-accent hover:text-fg", compact ? "h-8 px-3" : "px-4 py-6")}
        onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); go(e.dataTransfer.files); }}>
        <Upload size={14} /> {busy ? "Uploading…" : label}
        <input type="file" multiple={!replace && !category} className="hidden" onChange={(e) => go(e.target.files)} />
      </label>
      {msg && <p className={cn("mt-1.5 text-xs", msg.ok ? "text-ok" : "text-err")}>{msg.text}</p>}
    </div>
  );
}
