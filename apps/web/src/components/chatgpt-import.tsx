"use client";

import { useState } from "react";
import { importChatsAction } from "@/app/actions";
import { Button } from "./ui";

type Chat = { title: string; when: string; text: string };
const LIMIT = 60_000;

/** ChatGPT's export stores each chat as a tree of messages. This walks it into plain "You: … / ChatGPT: …" lines, oldest first. */
function readExport(raw: unknown): Chat[] {
  if (!Array.isArray(raw)) throw new Error("That isn't ChatGPT's conversations.json.");
  return raw.map((c: { title?: string; create_time?: number; mapping?: Record<string, { message?: { author?: { role?: string }; create_time?: number; content?: { parts?: unknown[] } } }> }) => {
    const lines = Object.values(c.mapping ?? {})
      .map((n) => n.message)
      .filter((m) => m && (m.author?.role === "user" || m.author?.role === "assistant"))
      .sort((a, b) => (a!.create_time ?? 0) - (b!.create_time ?? 0))
      .map((m) => `${m!.author!.role === "user" ? "You" : "ChatGPT"}: ${(m!.content?.parts ?? []).filter((p) => typeof p === "string").join(" ").trim()}`)
      .filter((l) => l.length > 12);
    return { title: c.title || "Untitled chat", when: c.create_time ? new Date(c.create_time * 1000).toLocaleDateString([], { month: "short", year: "numeric" }) : "", text: lines.join("\n") };
  }).filter((c) => c.text.length >= 40);
}

/**
 * Pick chats from a ChatGPT data export. The file is read here in the browser and never uploaded; only the chats that are
 * ticked are sent to Atlas, which then lists what it found for checking.
 */
export function ChatGPTImport() {
  const [chats, setChats] = useState<Chat[] | null>(null);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  async function open(file?: File) {
    if (!file) return;
    setNote(null);
    if (file.size > 400 * 1024 * 1024) return setNote({ ok: false, text: "That file is over 400 MB, too large to open in the browser. Paste the chats you want instead." });
    try {
      setChats(readExport(JSON.parse(await file.text())));
      setPicked(new Set());
    } catch (e) {
      setChats(null);
      setNote({ ok: false, text: e instanceof SyntaxError ? "That file isn't valid JSON. Choose conversations.json from the export." : (e as Error).message });
    }
  }
  async function send() {
    setBusy(true);
    // Atlas reads up to 60,000 characters of a chat. Cut here, in the browser: five uncut long chats would be too big to send at all.
    const r = await importChatsAction([...picked].map((i) => chats![i].text.slice(0, LIMIT)));
    setBusy(false);
    setNote(r.error ? { ok: false, text: r.error } : { ok: true, text: `Atlas is reading ${picked.size} ${picked.size === 1 ? "chat" : "chats"} on your Mac. What it finds appears above under “to check”` });
    if (!r.error) setPicked(new Set());
  }
  return (
    <div className="space-y-3 border-t border-line p-4">
      <p className="text-xs text-muted">Or use your full export: in ChatGPT open Settings, Data controls, Export data. Unzip the file OpenAI emails you and choose <span className="font-mono">conversations.json</span>. It is read in this browser; only the chats you tick are sent to Atlas.</p>
      <label className="inline-flex h-9 cursor-pointer items-center rounded-md border border-line px-3 text-[13px] hover:bg-panel-2 md:h-8">
        Choose conversations.json<input type="file" accept="application/json,.json" className="hidden" onChange={(e) => open(e.target.files?.[0])} />
      </label>
      {chats && (
        <>
          <ul className="max-h-64 divide-y divide-line overflow-y-auto rounded-md border border-line">
            {chats.map((c, i) => (
              <li key={i}>
                <label className="flex min-h-10 items-center gap-3 px-3 py-2 text-[13px]">
                  <input type="checkbox" checked={picked.has(i)} disabled={!picked.has(i) && picked.size >= 5}
                    onChange={(e) => setPicked((cur) => { const next = new Set(cur); if (e.target.checked) next.add(i); else next.delete(i); return next; })} />
                  <span className="min-w-0 flex-1 truncate">{c.title}{c.text.length > LIMIT && <span className="text-muted"> · long, the first part is read</span>}</span>
                  <span className="shrink-0 text-xs text-muted">{c.when}</span>
                </label>
              </li>
            ))}
            {!chats.length && <li className="px-3 py-2 text-[13px] text-muted">No chats with text in that file</li>}
          </ul>
          <div className="flex items-center gap-3">
            <Button variant="secondary" disabled={busy || !picked.size} onClick={send}>{busy ? "Sending…" : `Read ${picked.size || ""} selected`}</Button>
            <span className="text-xs text-muted">Up to 5 at a time</span>
          </div>
        </>
      )}
      {note && <p role="status" className={note.ok ? "text-xs text-ok" : "text-xs text-err"}>{note.text}</p>}
    </div>
  );
}
