"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ArrowUp, Check, History, Maximize2, Minimize2, Pencil, RotateCcw, Square, Trash2, X } from "lucide-react";
import { Fragment, useCallback, useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { askAtlasAction, chatEmailAction, deleteChatAction, newChatAction, renameChatAction, resolveAtlasAction, retryAtlasAction, stopAtlasAction } from "@/app/actions";
import type { ShownSelection } from "./selection";
import { Button, cn, inputCls } from "./ui";
import { Steps, type Step } from "./working";

type Act = { id: string; summary: string; status: "proposed" | "running" | "done" | "declined" | "failed"; result: string | null; link: string | null };
type Message = { id: string; role: "user" | "agent" | "system"; content: string; status: string; stale: boolean; stopped?: boolean; progress: string | null; steps: Step[]; actions: Act[] };
type Project = { id: string; title: string };
type FollowDraft = { id: string; version: number; status: string; to: string; name: string | null; subject: string; body: string; passed: boolean; checked: boolean; problems: string[]; from: string | null; attachments: string[] };
type Follow = { id: string; title: string; status: string; running: boolean; question: string | null; reading: boolean; searches: number; foundThisRun: number; results: number; steps: Step[]; drafts: FollowDraft[]; sent: number; waiting: number; needsFixing: number; phase?: string | null };

/** One email a chat-started project wrote: read it, then Send (this exact version), Edit (opens it), or Skip. */
function ChatEmail({ d, onDone }: { d: FollowDraft; onDone: (error?: string) => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<"send" | "skip" | null>(null);
  const out = d.status === "queued" || d.status === "sending";
  async function act(op: "send" | "skip") {
    if (op === "send" && !window.confirm(`Send this email now?\n\nFrom: ${d.from}\nTo: ${d.name ? `${d.name} <${d.to}>` : d.to}\nSubject: ${d.subject}${d.attachments.length ? `\nAttached: ${d.attachments.join(", ")}` : ""}`)) return;
    setBusy(op);
    const r = await chatEmailAction(d.id, d.version, op);
    setBusy(null);
    onDone(r.error);
  }
  return (
    <div className="rounded-md border border-line bg-panel p-2.5">
      <div className="text-xs text-muted">To <span className="text-fg">{d.name ?? d.to}</span>{d.name && <> · {d.to}</>}</div>
      <div className="text-xs text-muted">From {d.from ? <span className="text-fg">{d.from}</span> : <span className="text-warn">no mailbox chosen yet</span>}</div>
      <div className="mt-0.5 font-medium">{d.subject}</div>
      <p className={cn("mt-1 whitespace-pre-wrap break-words text-xs text-muted", !open && "line-clamp-4")}>{d.body}</p>
      {d.body.length > 240 && <button type="button" onClick={() => setOpen(!open)} className="text-xs text-accent">{open ? "Show less" : "Read all"}</button>}
      {d.attachments.length > 0 && <div className="mt-1 text-xs text-muted">Attached: <span className="text-fg">{d.attachments.join(", ")}</span></div>}
      {!d.checked ? <p className="mt-1 text-xs text-warn">Not checked yet. Open it to run the checks before sending.</p>
        : !d.passed && <p className="mt-1 text-xs text-err">Needs a fix before it can go: {d.problems.join("; ") || "open it to see what"}</p>}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {out ? <span className="inline-flex items-center gap-1 text-xs text-muted"><Check size={13} className="text-ok" /> Sending…</span> : <>
          {d.passed && d.from && <Button variant="primary" disabled={!!busy} onClick={() => act("send")}>{busy === "send" ? "Sending…" : "Send…"}</Button>}
          <Link href={`/approvals?draft=${d.id}`} className="h-8 rounded-md px-2 text-xs leading-8 text-accent hover:bg-panel-2">Open to edit</Link>
          <Button variant="ghost" disabled={!!busy} onClick={() => act("skip")}>Skip</Button>
        </>}
      </div>
    </div>
  );
}

/** A project started from the chat, followed in the chat: what it is doing right now and the emails it wrote. */
function FollowCard({ f, onDone }: { f: Follow; onDone: (error?: string) => void }) {
  const counts = `${f.searches} web ${f.searches === 1 ? "search" : "searches"} · ${f.foundThisRun} new${f.sent ? ` · ${f.sent} sent in all` : ""}`;
  const title = f.reading ? "Reading your request…" : f.running ? <>{f.phase ?? "Working"}… <span className="text-muted">{counts}</span></>
    : <>{f.status === "paused" ? "Paused" : "Finished"} · <span className="text-muted">{counts}</span></>;
  return (
    <div className="mt-2 space-y-2">
      <Steps live={f.running} steps={f.steps} title={title} />
      {f.question && <p className="text-xs text-warn">Atlas has a question before it starts: {f.question} <Link href={`/projects/${f.id}`} className="text-accent underline">Answer</Link></p>}
      {f.drafts.map((d) => <ChatEmail key={`${d.id}@${d.version}`} d={d} onDone={onDone} />)}
      {!f.running && !f.drafts.length && !f.results && !f.question && <p className="text-xs text-muted">It found nothing this time. <Link href={`/projects/${f.id}`} className="text-accent underline">See what it tried</Link></p>}
    </div>
  );
}
type Earlier = { at: string; ended: string; messages: number; first: string | null; title: string | null };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Turns [name](/path) into a link inside Atlas and [name](https://…) into a link that opens in a new tab with its site shown,
 * so the label cannot hide where it goes. The path is resolved first: anything that leaves Atlas's pages (another host, /api/…,
 * "/a/../api/…") stays plain text.
 */
function rich(text: string): ReactNode[] {
  return text.split(/(\[[^\]\n]+\]\((?:\/|https:\/\/)[^)\s]*\))/g).map((part, i) => {
    const m = part.match(/^\[([^\]]+)\]\(((?:\/|https:\/\/)[^)\s]*)\)$/);
    if (!m || !URL.canParse(m[2], "https://atlas.invalid")) return <Fragment key={i}>{part}</Fragment>;
    const u = new URL(m[2], "https://atlas.invalid");
    if (u.host === "atlas.invalid") {
      if (!m[2].startsWith("/") || u.pathname === "/api" || u.pathname.startsWith("/api/")) return <Fragment key={i}>{m[1]}</Fragment>;
      return <Link key={i} href={u.pathname + u.search} className="text-accent underline underline-offset-2">{m[1]}</Link>;
    }
    return <a key={i} href={u.href} target="_blank" rel="noreferrer noopener" className="text-accent underline underline-offset-2">{m[1]} <span className="text-muted">({u.host})</span></a>;
  });
}

/** What the user is looking at, read from the address bar. The server re-checks every id. */
function useContext(projects: Project[]) {
  const path = usePathname();
  const q = useSearchParams();
  // What the page shows without saying so in the address (the first email or conversation of a list).
  const [shown, setShown] = useState<ShownSelection>({});
  useEffect(() => {
    const read = () => setShown((window as unknown as { __atlasShown?: ShownSelection }).__atlasShown ?? {});
    read();
    window.addEventListener("atlas:shown", read);
    return () => window.removeEventListener("atlas:shown", read);
  }, []);
  const pick = (k: string) => { const v = q.get(k) ?? ""; return UUID.test(v) ? v : undefined; };
  const inProject = path.match(/^\/projects\/([0-9a-f-]{36})/)?.[1];
  const ctx = {
    path: path + (q.toString() ? `?${q}` : ""),
    projectId: inProject,
    contactId: inProject ? pick("item") : path === "/contacts" ? pick("contact") : undefined,
    draftId: pick("draft") ?? shown.draftId,
    threadId: path === "/inbox" ? pick("thread") ?? shown.threadId : undefined,
    documentId: path === "/files" ? pick("doc") : undefined,
  };
  const project = projects.find((p) => p.id === inProject);
  const thing = ctx.draftId ? "this email" : ctx.threadId ? "this conversation" : ctx.contactId ? (inProject ? "this person and their email" : "this person") : ctx.documentId ? "this file" : null;
  return { ctx, project, thing };
}

/** Panel width on wide screens: dragged by its left edge, kept between visits. CSS still caps it so the page keeps room. */
const MIN_W = 320;
const MAX_W = 760;
const clampW = (w: number) => Math.round(Math.min(MAX_W, Math.max(MIN_W, w)));

export function AskAtlas({ projects, onClose, prefill }: { projects: Project[]; onClose: () => void; prefill?: { text: string; n: number } }) {
  const router = useRouter();
  // The panel only ever appears after the page has loaded (never on the server), so the saved size is read at once: no jump.
  const [width, setWidth] = useState(() => clampW(Number(localStorage.getItem("atlas:ask-width")) || 380));
  const [wide, setWide] = useState(() => localStorage.getItem("atlas:ask-wide") === "1");
  const saveWidth = (w: number) => { const c = clampW(w); setWidth(c); localStorage.setItem("atlas:ask-width", String(c)); };
  const toggleWide = () => setWide((cur) => { localStorage.setItem("atlas:ask-wide", cur ? "0" : "1"); return !cur; });
  function startDrag(e: ReactPointerEvent<HTMLDivElement>) {
    e.preventDefault();
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    setWide(false);
    localStorage.setItem("atlas:ask-wide", "0");
    const right = handle.parentElement!.getBoundingClientRect().right;
    const move = (ev: PointerEvent) => setWidth(clampW(right - ev.clientX));
    const up = (ev: PointerEvent) => {
      saveWidth(right - ev.clientX);
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", up);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", up);
  }
  const { ctx, project, thing } = useContext(projects);
  // Which conversation this is follows from what is selected; the server works it out and tells us the project.
  const where = new URLSearchParams(Object.entries({ project: ctx.projectId, draft: ctx.draftId, thread: ctx.threadId }).filter(([, v]) => v) as [string, string][]).toString();
  // The person or file picked only changes what "Looking at" names, not which conversation this is.
  const also = new URLSearchParams(Object.entries({ contact: ctx.contactId, doc: ctx.documentId }).filter(([, v]) => v) as [string, string][]).toString();
  const lookKey = `${where}&${also}`;
  // The server names the exact email and version, conversation, person or file. Shown only for the selection it was read for.
  const [looking, setLooking] = useState<{ key: string; text: string | null } | null>(null);
  const [threadProject, setThreadProject] = useState<string | null>(ctx.projectId ?? null);
  const [messages, setMessages] = useState<Message[] | null>(null);
  const [follows, setFollows] = useState<Record<string, Follow>>({});
  const [earlier, setEarlier] = useState<Earlier[]>([]);
  // "list" shows the earlier chats; a string shows that one, read-only.
  const [past, setPast] = useState<null | "list" | string>(null);
  const [find, setFind] = useState("");
  const [macOnline, setMacOnline] = useState(true);
  const [aiReady, setAiReady] = useState(true);
  // What was typed and not sent survives closing the panel or moving to another page (this tab only).
  const [text, setTextState] = useState(() => sessionStorage.getItem("atlas:ask-text") ?? "");
  const setText = (t: string) => { setTextState(t); if (t) sessionStorage.setItem("atlas:ask-text", t); else sessionStorage.removeItem("atlas:ask-text"); };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const bottom = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const query = new URLSearchParams(`${where}&${also}`);
      if (past && past !== "list") query.set("past", past);
      if (past === "list" && find.trim()) query.set("find", find.trim());
      const r = await fetch(`/api/assistant?${query}`, { cache: "no-store", signal });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? "Couldn't load the conversation.");
      setMessages(j.messages);
      setFollows(j.follows ?? {});
      setEarlier(j.earlier ?? []);
      setThreadProject(j.projectId);
      setLooking({ key: lookKey, text: j.looking ?? null });
      setMacOnline(j.macOnline);
      setAiReady(j.aiReady);
      setError("");
    } catch (e) {
      if (!signal?.aborted) setError((e as Error).message);
    }
  }, [where, also, lookKey, past, find]);

  // An answer is on its way. One that has waited ten minutes is stuck (the worker died): it gets "Ask again" instead of a spinner.
  const pending = (m: Message) => m.role === "user" && (m.status === "new" || m.status === "pending_answer");
  const stuck = (m: Message) => pending(m) && m.stale;
  const waiting = !past && !!messages?.some((m) => pending(m) && !stuck(m)); // an earlier chat is only read, never waited on
  const following = Object.values(follows).some((f) => f.running || f.drafts.some((d) => d.status === "queued" || d.status === "sending"));
  const working = !!messages?.some((m) => m.actions.some((a) => a.status === "done" && /Rewriting/.test(a.result ?? "")));
  // A different conversation (another project, email or chat) starts from "Loading…"; picking another person in the same one doesn't.
  const resetKey = `${where}|${past}|${find}`;
  const lastReset = useRef("");
  useEffect(() => {
    if (lastReset.current !== resetKey) { lastReset.current = resetKey; setMessages(null); }
    const ac = new AbortController();
    void load(ac.signal);
    return () => ac.abort();
  }, [load, resetKey]);
  // Something was just asked from elsewhere (the Home box) while the panel was already open: show it and wait for the answer.
  useEffect(() => {
    const again = () => void load();
    window.addEventListener("atlas:ask", again);
    return () => window.removeEventListener("atlas:ask", again);
  }, [load]);
  // Poll only while an answer is on its way, or a project started here is working (slower: research takes minutes).
  useEffect(() => {
    if (!waiting && !following) return;
    const t = window.setInterval(() => { if (!document.hidden) void load(); }, waiting ? 2500 : 5000);
    return () => window.clearInterval(t);
  }, [waiting, following, load]);
  // When an answer lands, the page behind may be stale (a rewritten email, a new note): refresh it once.
  const answered = messages?.filter((m) => m.role !== "user").length ?? 0;
  const seen = useRef(0);
  useEffect(() => {
    if (answered > seen.current && seen.current > 0) router.refresh();
    seen.current = answered;
  }, [answered, router]);
  // Moving to another page or selection is another conversation: leave the earlier-chats view and don't mistake its messages for new answers.
  useEffect(() => { setPast(null); setFind(""); seen.current = 0; }, [where]);
  useEffect(() => { bottom.current?.scrollIntoView({ block: "end" }); }, [messages?.length, waiting]);
  useEffect(() => { input.current?.focus(); }, []);
  // "New email" and similar shortcuts start the message; the person finishes it.
  useEffect(() => {
    if (!prefill?.text) return;
    setPast(null);
    setText(prefill.text);
    requestAnimationFrame(() => { const el = input.current; if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } });
  }, [prefill?.n, prefill?.text]);

  async function send() {
    const body = text.trim();
    if (!body || busy) return;
    setBusy(true);
    setError("");
    const r = await askAtlasAction(body, ctx);
    setBusy(false);
    if (r.error) return setError(r.error);
    setText("");
    await load();
  }
  async function answer(a: Act, accept: boolean) {
    const r = await resolveAtlasAction(a.id, accept);
    if (r.error) setError(r.error);
    await load();
    router.refresh();
  }

  const named = looking?.key === lookKey ? looking.text : null;
  const label = [project?.title, named ?? thing].filter(Boolean).join(" · ") || "Everything in Atlas";

  async function stop(m: Message) {
    const r = await stopAtlasAction(m.id);
    if (r.error) setError(r.error);
    await load();
  }

  const ideas = thing === "this email" || thing === "this person and their email" ? ["make this shorter n less formal", "why this person?", "dont mention my gpa"]
    : thing === "this conversation" ? ["draft a reply saying yes, im free next week", "what did they ask for?"]
    : project ? ["who should i follow up with?", "what happened since yesterday?", "who replied?"]
    : ["what needs me today?", "find the email i sent about the internship", "remember i like short follow-ups"];

  return (
    <aside
      aria-label="Ask Atlas"
      style={{ "--ask-w": `${wide ? MAX_W * 2 : width}px` } as CSSProperties}
      onKeyDown={(e) => { if (e.key === "Escape" && !e.defaultPrevented) { e.preventDefault(); onClose(); } }}
      // Phone: the whole screen above the bottom bar. Tablet: a panel over the page, so the page keeps its width.
      // Wide screens: a column beside the page, as wide as the person made it, never more than about half the screen.
      className="fixed inset-x-0 top-0 bottom-14 z-40 flex flex-col border-l border-line bg-panel md:inset-x-auto md:right-0 md:bottom-0 md:w-[var(--ask-w)] md:max-w-[calc(100vw-4rem)] md:shadow-2xl min-[68.75rem]:sticky min-[68.75rem]:right-auto min-[68.75rem]:h-screen min-[68.75rem]:max-w-[55vw] min-[68.75rem]:shrink-0 min-[68.75rem]:shadow-none"
    >
      <div
        role="separator" aria-orientation="vertical" aria-label="Resize Ask Atlas" tabIndex={0}
        aria-valuenow={width} aria-valuemin={MIN_W} aria-valuemax={MAX_W}
        title="Drag to resize. Double-click for the usual width."
        onPointerDown={startDrag}
        onDoubleClick={() => { saveWidth(380); setWide(false); localStorage.setItem("atlas:ask-wide", "0"); }}
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft" || e.key === "ArrowRight") { e.preventDefault(); setWide(false); saveWidth(width + (e.key === "ArrowLeft" ? 40 : -40)); }
        }}
        className="absolute inset-y-0 -left-1 z-10 hidden w-2 cursor-col-resize touch-none outline-none hover:bg-accent/30 focus-visible:bg-accent/50 md:block"
      />
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-line px-4">
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold">Ask Atlas</div>
        </div>
        {(earlier.length > 0 || find) && !past && <button type="button" onClick={() => setPast("list")} aria-label="Earlier chats" title="Earlier chats" className="grid size-9 place-items-center rounded-md text-muted hover:bg-panel-2 hover:text-fg"><History size={16} /></button>}
        {past && <button type="button" onClick={() => setPast(null)} className="h-9 rounded-md px-2 text-xs text-accent hover:bg-panel-2">Back to this chat</button>}
        {!!messages?.length && !waiting && !past && <button type="button" onClick={async () => { await newChatAction(threadProject); await load(); }} className="h-9 rounded-md px-2 text-xs text-muted hover:bg-panel-2 hover:text-fg" title="Earlier messages are kept but no longer shown or used">New chat</button>}
        <button type="button" onClick={toggleWide} aria-label={wide ? "Make Ask Atlas narrower" : "Make Ask Atlas wider"} aria-pressed={wide} title={wide ? "Narrower" : "Wider"} className="hidden size-9 place-items-center rounded-md text-muted hover:bg-panel-2 hover:text-fg md:grid">{wide ? <Minimize2 size={16} /> : <Maximize2 size={16} />}</button>
        <button type="button" onClick={onClose} aria-label="Close Ask Atlas" title="Close (Esc or ⌘J)" className="grid size-9 place-items-center rounded-md text-muted hover:bg-panel-2 hover:text-fg"><X size={18} /></button>
      </div>
      <div className="shrink-0 border-b border-line px-4 py-2 text-xs text-muted">Looking at: <span className="text-fg">{label}</span></div>

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4" role="log" aria-live="polite">
        {past === "list" && <input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Search earlier chats" aria-label="Search earlier chats" className={inputCls} />}
        {past === "list" && (
          <ul className="space-y-2">
            {earlier.map((c) => (
              <li key={c.at} className="flex items-start gap-2 rounded-md border border-line p-3 text-[13px]">
                <button type="button" onClick={() => setPast(c.at)} className="min-w-0 flex-1 text-left hover:text-accent">
                  <span className="line-clamp-2">{c.title ?? c.first ?? "(no question)"}</span>
                  <span className="mt-1 block text-xs text-muted">{new Date(c.ended).toLocaleDateString([], { month: "short", day: "numeric" })} · {c.messages} messages</span>
                </button>
                <button type="button" aria-label="Rename this chat" title="Rename this chat" className="grid size-8 shrink-0 place-items-center rounded-md text-muted hover:bg-panel-2 hover:text-fg"
                  onClick={async () => { const t = window.prompt("Name this chat", c.title ?? c.first ?? ""); if (t !== null) { await renameChatAction(threadProject, c.at, t); await load(); } }}><Pencil size={14} /></button>
                <button type="button" aria-label="Delete this chat" title="Delete this chat" className="grid size-8 shrink-0 place-items-center rounded-md text-muted hover:bg-panel-2 hover:text-err"
                  onClick={async () => { if (window.confirm("Delete this chat for good? What Atlas did in it stays done.")) { await deleteChatAction(threadProject, c.at); await load(); } }}><Trash2 size={14} /></button>
              </li>
            ))}
            {!earlier.length && <li className="text-[13px] text-muted">{find.trim() ? "No earlier chat mentions that" : "No earlier chats"}</li>}
          </ul>
        )}
        {past !== "list" && messages === null && !error && <p className="text-[13px] text-muted">Loading…</p>}
        {past !== "list" && !past && messages?.length === 0 && (
          <div className="space-y-3 text-[13px] text-muted">
            <p>Ask or tell me anything, the way you&apos;d text it. I can see what you&apos;re looking at.</p>
            <div className="flex flex-col items-start gap-2">
              {ideas.map((i) => <button key={i} type="button" onClick={() => { setText(i); input.current?.focus(); }} className="rounded-md border border-line px-2 py-1 text-left hover:text-fg">{i}</button>)}
            </div>
          </div>
        )}
        {past !== "list" && messages?.map((m) => (
          <div key={m.id} className={cn("text-[13px] leading-relaxed", m.role === "user" && "ml-8 rounded-lg bg-panel-2 px-3 py-2", m.role === "system" && "text-warn")}>
            <p className="whitespace-pre-wrap break-words">{m.role === "agent" ? rich(m.content) : m.content}</p>
            {m.role === "user" && (pending(m) && !stuck(m) && !past ? aiReady && macOnline && <Steps live steps={m.steps ?? []} className="mt-2 -mx-3 -mb-2 border-t border-line/60 px-3 py-2" />
              : !!m.steps?.length && <Steps live={false} steps={m.steps} className="mt-2 -mx-3 -mb-2 border-t border-line/60 px-3 py-2" />)}
            {m.role === "user" && !past && pending(m) && !stuck(m) && (
              <button type="button" onClick={() => stop(m)} className="mt-1 inline-flex items-center gap-1 text-xs text-muted hover:text-fg"><Square size={11} /> Stop</button>
            )}
            {m.role === "user" && m.stopped && <p className="mt-1 text-xs text-muted">Stopped. Atlas did nothing for this.</p>}
            {m.role === "user" && !past && (m.status === "failed" || stuck(m)) && (
              <button type="button" onClick={async () => { await retryAtlasAction(m.id); await load(); }} className="mt-1 inline-flex items-center gap-1 text-xs text-accent"><RotateCcw size={12} /> Ask again</button>
            )}
            {m.actions.map((a) => (
              <div key={a.id} className="mt-2 rounded-md border border-line p-3">
                <div className="font-medium">{a.summary}</div>
                {a.status === "proposed" && !past ? (
                  <div className="mt-2 flex gap-2">
                    <Button variant="primary" onClick={() => answer(a, true)}>Yes, do it</Button>
                    <Button variant="ghost" onClick={() => answer(a, false)}>No</Button>
                  </div>
                ) : (
                  <p className={cn("mt-1 flex items-start gap-1.5 text-xs", a.status === "failed" ? "text-err" : "text-muted")}>
                    {a.status === "done" && <Check size={13} className="mt-0.5 shrink-0 text-ok" />}
                    <span>{a.status === "declined" ? "Not done, as you said." : a.status === "running" ? "Doing this now…" : a.status === "failed" ? `Couldn't do this: ${a.result}` : a.result}{a.link && a.status === "done" && <> <Link href={a.link} className="text-accent underline underline-offset-2">Open</Link></>}</span>
                  </p>
                )}
                {a.status === "done" && !past && (() => { const f = follows[a.link?.match(/^\/projects\/([0-9a-f-]{36})$/)?.[1] ?? ""]; return f ? <FollowCard f={f} onDone={async (err) => { await load(); if (err) setError(err); router.refresh(); }} /> : null; })()}
              </div>
            ))}
          </div>
        ))}
        {waiting && (!aiReady || !macOnline) && <p className="text-xs text-muted">{!aiReady ? <>No AI is connected, so Atlas can&apos;t answer yet. <Link href="/integrations" className="text-accent underline">Connect one</Link></> : "Waiting for your Mac. The AI runs there, so the answer comes when it is on."}</p>}
        {!waiting && working && !past && <p className="text-xs text-muted">Rewrites appear on the page when they are ready.</p>}
        {error && <p role="alert" className="text-xs text-err">{error}</p>}
        <div ref={bottom} />
      </div>

      {past && <p className="shrink-0 border-t border-line p-3 text-xs text-muted">An earlier chat, kept for reference. Atlas no longer reads it.</p>}
      <div className={cn("shrink-0 border-t border-line p-3", past && "hidden")}>
        <div className="flex items-end gap-2 rounded-lg border border-line bg-panel p-2 has-[textarea:focus]:border-accent has-[textarea:focus]:ring-1 has-[textarea:focus]:ring-accent">
          <textarea
            ref={input} value={text} rows={2} maxLength={20000} aria-label="Message Atlas" placeholder="Message Atlas"
            className="w-full resize-none bg-transparent text-base md:text-[13px] outline-none placeholder:text-muted/70 focus-visible:outline-none p-1"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void send(); } }}
          />
          <button type="button" onClick={send} disabled={busy || !text.trim()} aria-label="Send" className="grid size-9 shrink-0 place-items-center rounded-md bg-accent text-accent-fg disabled:opacity-40"><ArrowUp size={16} /></button>
        </div>
      </div>
    </aside>
  );
}
