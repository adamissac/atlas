"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { askAtlasAction, createFromBriefAction } from "@/app/actions";
import { routeRequest } from "@atlas/core/domain/route";
import { Button } from "./ui";

const EXAMPLES = [
  "find profs working on LLM training n draft emails, use my resume",
  "summer internships in robotics with deadlines",
  "companies that might need our product, and what problems they have",
];

/** The one box that starts work: write what you want, however roughly. Atlas saves it and shows what it understood. */
export function Composer({ autoFocus }: { autoFocus?: boolean }) {
  const router = useRouter();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [files, setFiles] = useState<{ id: string; name: string }[]>([]);
  async function attach(list: FileList | null) {
    if (!list?.length) return;
    const fd = new FormData();
    [...list].forEach((f) => fd.append("file", f));
    setBusy(true);
    const r = await fetch("/api/upload", { method: "POST", body: fd }).then((x) => x.json()).catch(() => ({ error: "Upload failed" }));
    setBusy(false);
    const results = (r.results ?? []) as { name: string; documentId?: string; error?: string }[];
    const bad = results.filter((x) => x.error).map((x) => `${x.name}: ${x.error}`);
    setError(r.error ?? bad.join("; "));
    setFiles((cur) => [...cur, ...results.filter((x) => x.documentId).map((x) => ({ id: x.documentId!, name: x.name }))]);
  }
  async function go() {
    if (!text.trim() || busy) return;
    setBusy(true);
    setError("");
    // A question, one email or "remember…" goes to Ask Atlas; only ongoing work over many people or results becomes a project.
    if (routeRequest(text) === "ask" && !files.length) {
      const a = await askAtlasAction(text, { path: "/" });
      setBusy(false);
      if (a.error) return setError(a.error);
      setText("");
      window.dispatchEvent(new Event("atlas:ask"));
      return;
    }
    const r = await createFromBriefAction(text, files.map((f) => f.id));
    if (r.error || !r.id) { setBusy(false); return setError(r.error ?? "That didn't save. Try again."); }
    router.push(`/projects/${r.id}`);
  }
  return (
    <div>
      <div className="rounded-lg border border-line bg-panel p-3 has-[textarea:focus]:border-accent has-[textarea:focus]:ring-1 has-[textarea:focus]:ring-accent">
        <textarea
          value={text} autoFocus={autoFocus} rows={3} maxLength={20000} aria-label="What do you want to do?"
          placeholder="Say it however it comes out. e.g. find more profs doing LLM training research, use my resume, dont email anyone twice"
          className="w-full resize-none bg-transparent text-base md:text-[13px] outline-none placeholder:text-muted/70 focus-visible:outline-none px-1 py-1 leading-relaxed"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void go(); } }}
        />
        <div className="mt-2 flex items-center gap-3">
          <label className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-md px-1 text-xs text-muted hover:text-fg">
            + Attach files<input type="file" multiple className="hidden" onChange={(e) => attach(e.target.files)} />
          </label>
          <span className="mr-auto truncate text-xs text-muted">{files.length ? files.map((f) => f.name).join(", ") : "Questions and one-off emails go to Ask Atlas. Bigger jobs become a project."}</span>
          <Button variant="primary" disabled={busy || !text.trim()} onClick={go}>{busy ? "Reading…" : "Continue"}</Button>
        </div>
      </div>
      {error && <p role="alert" className="mt-2 text-xs text-err">{error}</p>}
      {!text && (
        <div className="mt-2 flex flex-wrap gap-2">
          {EXAMPLES.map((e) => <button key={e} type="button" onClick={() => setText(e)} className="rounded-md border border-line px-2 py-1 text-left text-xs text-muted hover:text-fg">{e}</button>)}
        </div>
      )}
    </div>
  );
}
