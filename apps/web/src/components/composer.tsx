"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { createFromBriefAction } from "@/app/actions";
import { Button, inputCls } from "./ui";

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
  async function go() {
    if (!text.trim() || busy) return;
    setBusy(true);
    setError("");
    const r = await createFromBriefAction(text);
    if (r.error || !r.id) { setBusy(false); return setError(r.error ?? "That didn't save. Try again."); }
    router.push(`/projects/${r.id}`);
  }
  return (
    <div>
      <div className="rounded-lg border border-line bg-panel p-3 focus-within:border-accent">
        <textarea
          value={text} autoFocus={autoFocus} rows={3} maxLength={20000} aria-label="What do you want to do?"
          placeholder="Say it however it comes out. e.g. find more profs doing LLM training research, use my resume, dont email anyone twice"
          className={`${inputCls} resize-none border-0 bg-transparent px-1 py-1 leading-relaxed focus:border-0`}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void go(); } }}
        />
        <div className="mt-2 flex items-center justify-between gap-3">
          <span className="text-xs text-muted">Nothing starts until you say so</span>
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
