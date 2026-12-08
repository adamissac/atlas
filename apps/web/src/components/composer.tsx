"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { askAtlasAction, createFromBriefAction } from "@/app/actions";
import { routeRequest, routeTask } from "@atlas/core/domain/route";
import { followUpQuestions, withAnswers, type FollowUpQuestion } from "@atlas/core/domain/ask-first";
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
  // After the first Continue: a few optional questions about what they may not have thought to say (null = not asked yet).
  const [questions, setQuestions] = useState<FollowUpQuestion[] | null>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const firstAnswer = useRef<HTMLInputElement>(null);
  const firstYesNo = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (questions?.length) (firstAnswer.current ?? firstYesNo.current)?.focus(); }, [questions]);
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
  async function go(skip = false) {
    if (!text.trim() || busy) return;
    // Work in a browser (a form, an application, a portal) goes to Tasks, filled in and ready to start: the owner checks the link first.
    const task = files.length ? null : routeTask(text);
    if (task) return router.push(`/tasks?goal=${encodeURIComponent(text.trim().slice(0, 1500))}&link=${encodeURIComponent(task.link)}`);
    // A question, one email or "remember…" goes to Ask Atlas; only ongoing work over many people or results becomes a project.
    const route = routeRequest(text) === "ask" && !files.length ? "ask" : "project";
    if (questions === null) {
      const qs = followUpQuestions(text, { route, hasFiles: files.length > 0 });
      if (qs.length) { setQuestions(qs); setAnswers({}); return; }
    }
    const request = skip || !questions ? text.trim() : withAnswers(text, questions, answers);
    setBusy(true);
    setError("");
    if (route === "ask") {
      const a = await askAtlasAction(request, { path: "/" });
      setBusy(false);
      if (a.error) return setError(a.error);
      setText("");
      setQuestions(null);
      window.dispatchEvent(new Event("atlas:ask"));
      return;
    }
    const r = await createFromBriefAction(request, files.map((f) => f.id));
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
          onChange={(e) => { setText(e.target.value); setQuestions(null); }}
          onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void go(); } }}
        />
        {questions && questions.length > 0 && (
          <div className="mt-2 border-t border-line px-1 pt-3" role="group" aria-label="A few questions before Atlas starts">
            <p className="text-xs text-muted">A few things you might want in it. All optional.</p>
            <div className="mt-2 space-y-3">
              {questions.map((q, i) => (
                <div key={q.id}>
                  {q.kind === "yesno" ? (
                    <div className="flex items-center gap-2">
                      <span className="mr-1 text-[13px]">{q.question}</span>
                      {(["yes", "no"] as const).map((v, j) => (
                        <button key={v} ref={i === 0 && j === 0 ? firstYesNo : undefined} type="button" aria-pressed={answers[q.id] === v}
                          onClick={() => setAnswers((a) => ({ ...a, [q.id]: a[q.id] === v ? "" : v }))}
                          className={`h-8 rounded-md border px-3 text-xs ${answers[q.id] === v ? "border-accent bg-accent-soft text-fg" : "border-line text-muted hover:text-fg"}`}>
                          {v === "yes" ? "Yes" : "No"}
                        </button>
                      ))}
                    </div>
                  ) : (
                    <label className="block">
                      <span className="text-[13px]">{q.question}</span>
                      <input ref={i === 0 ? firstAnswer : undefined} value={answers[q.id] ?? ""} placeholder={q.placeholder} maxLength={600}
                        onChange={(e) => setAnswers((a) => ({ ...a, [q.id]: e.target.value }))}
                        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void go(); } }}
                        className="mt-1 w-full rounded-md border border-line bg-panel px-2.5 py-1.5 text-base outline-none placeholder:text-muted/70 focus:border-accent md:text-[13px]" />
                    </label>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
        <div className="mt-2 flex items-center gap-3">
          <label className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-md px-1 text-xs text-muted hover:text-fg">
            + Attach files<input type="file" multiple className="hidden" onChange={(e) => attach(e.target.files)} />
          </label>
          <span className="mr-auto truncate text-xs text-muted">{files.length ? files.map((f) => f.name).join(", ") : "Questions and one-off emails go to Ask Atlas. Bigger jobs become a project."}</span>
          {questions && questions.length > 0 && <Button variant="ghost" disabled={busy} onClick={() => go(true)}>Skip</Button>}
          <Button variant="primary" disabled={busy || !text.trim()} onClick={() => go()}>{busy ? "Reading…" : "Continue"}</Button>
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
