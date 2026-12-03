"use client";

import Link from "next/link";
import { X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { sendChatAction, resolveChangeRequestAction } from "@/app/actions";
import { ActionButton, ActionForm, Submit } from "./action-form";
import { Select, Textarea } from "./ui";

type Message = { id: string; role: string; kind: string; content: string; status: string };
type Project = { id: string; title: string };

export function ProjectAssistant({ projects, activeProject, onClose }: { projects: Project[]; activeProject?: string; onClose: () => void }) {
  const [choice, setChoice] = useState(activeProject ?? projects[0]?.id ?? "");
  const projectId = projects.some((p) => p.id === choice) ? choice : projects[0]?.id ?? "";
  useEffect(() => { if (activeProject) setChoice(activeProject); }, [activeProject]);
  return (
    <aside aria-label="Atlas project assistant" className="fixed inset-x-0 top-0 bottom-16 z-40 flex flex-col border-l border-line bg-panel md:sticky md:inset-auto md:top-0 md:h-screen md:w-[380px] md:shrink-0">
      <div className="flex items-center justify-between border-b border-line px-4 py-3">
        <div><div className="font-semibold">Ask Atlas</div><div className="text-xs text-muted">Your project assistant</div></div>
        <button type="button" onClick={onClose} aria-label="Close assistant" className="grid size-9 place-items-center rounded-md hover:bg-panel-2"><X size={18} /></button>
      </div>
      {projects.length ? <>
        <div className="border-b border-line p-3">
          <label className="mb-1 block text-xs text-muted" htmlFor="assistant-project">Context</label>
          <Select id="assistant-project" value={projectId} onChange={(e) => setChoice(e.target.value)} className="w-full">
            {projects.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
          </Select>
        </div>
        <Conversation key={projectId} projectId={projectId} />
      </> : <div className="p-4 text-sm text-muted">Create a project to ask questions about its work. <Link href="/projects/new" className="text-accent underline">New project</Link></div>}
    </aside>
  );
}

function Conversation({ projectId }: { projectId: string }) {
  const [messages, setMessages] = useState<Message[] | null>(null);
  const [error, setError] = useState("");
  const bottom = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!projectId) return;
    const controller = new AbortController();
    let active = true;
    let running = false;
    async function refresh() {
      if (running || !active || document.hidden) return;
      running = true;
      try {
        const r = await fetch("/api/assistant/messages?projectId=" + encodeURIComponent(projectId), { cache: "no-store", signal: controller.signal });
        const data = await r.json();
        if (!r.ok) throw new Error(data.error ?? "Could not load messages.");
        if (active) { setMessages(data.messages); setError(""); }
      } catch (e) {
        if (active && !controller.signal.aborted) setError((e as Error).message);
      } finally { running = false; }
    }
    void refresh();
    const interval = window.setInterval(refresh, 4000);
    document.addEventListener("visibilitychange", refresh);
    return () => { active = false; controller.abort(); window.clearInterval(interval); document.removeEventListener("visibilitychange", refresh); };
  }, [projectId]);
  const last = messages?.at(-1)?.id;
  useEffect(() => { bottom.current?.scrollIntoView({ block: "nearest" }); }, [last]);
  const pending = messages?.some((m) => m.role === "user" && m.kind === "chat" && m.status === "new");
  return <>
    <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4" role="log" aria-label="Project conversation">
      {messages === null && !error && <p className="text-sm text-muted">Loading conversation…</p>}
      {messages?.length === 0 && <div className="space-y-2 text-sm text-muted"><p>Ask about this project in your own words.</p><p>Try: “Why did you pick these people?” or “What should I follow up on?”</p></div>}
      {messages?.map((m) => m.kind === "permanent_change_request" ? (
        ["new", "pending_answer"].includes(m.status) && <div key={m.id} className="space-y-2 rounded-md border border-line p-3 text-sm">
          <div className="font-medium">Suggested instruction change</div><p className="whitespace-pre-wrap break-words">{m.content}</p>
          <div className="flex gap-2"><ActionButton action={resolveChangeRequestAction} hidden={{ messageId: m.id, decision: "confirm" }} variant="primary">Accept</ActionButton><ActionButton action={resolveChangeRequestAction} hidden={{ messageId: m.id, decision: "decline" }} variant="ghost">Decline</ActionButton></div>
        </div>
      ) : <div key={m.id} className={"rounded-lg p-3 text-[13px] " + (m.role === "user" ? "ml-5 bg-accent-soft" : "mr-3 border border-line")}>
        <div className="mb-1 text-[11px] font-medium text-muted">{m.role === "user" ? "You" : m.role === "agent" ? "Atlas" : "Status"}{m.kind === "temporary_instruction" ? " · instruction" : ""}</div>
        <p className="whitespace-pre-wrap break-words">{m.content}</p>
      </div>)}
      {pending && <p className="text-xs text-muted">Waiting for the project’s AI worker…</p>}
      {error && <p role="alert" className="text-xs text-err">{error}</p>}
      <div ref={bottom} />
    </div>
    <ActionForm action={sendChatAction} hidden={{ projectId, kind: "chat" }} resetOnSuccess className="space-y-2 border-t border-line p-3">
      <Textarea name="content" rows={3} placeholder="Ask anything about this project…" aria-label="Message Atlas" required maxLength={20000} />
      <div className="flex items-center justify-between gap-2"><Link href={`/projects/${projectId}?tab=chat`} className="text-xs text-muted hover:text-fg">Full conversation</Link><Submit>Send</Submit></div>
    </ActionForm>
  </>;
}
