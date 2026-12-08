"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";

type Item = { label: string; hint: string; href: string };

/** ⌘K palette: navigation, projects, and live search over contacts/threads via /api/search. */
export function CommandPalette({ open, onClose, projects, nav }: { open: boolean; onClose: () => void; projects: { id: string; title: string }[]; nav: { href: string; label: string }[] }) {
  const router = useRouter();
  const [q, setQ] = useState("");
  const [remote, setRemote] = useState<Item[]>([]);
  const [i, setI] = useState(0);
  const input = useRef<HTMLInputElement>(null);

  // Focus goes back to whatever had it before the search opened.
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const el = document.activeElement;
    opener.current = el instanceof HTMLElement && el !== document.body ? el : null;
    setQ(""); setI(0);
    setTimeout(() => input.current?.focus(), 10);
  }, [open]);
  const close = () => {
    const back = opener.current;
    opener.current = null;
    onClose();
    requestAnimationFrame(() => { if (back?.isConnected) back.focus(); });
  };
  useEffect(() => {
    if (!open || q.trim().length < 2) { setRemote([]); return; }
    const ac = new AbortController();
    const t = setTimeout(() => {
      fetch(`/api/search?q=${encodeURIComponent(q)}`, { signal: ac.signal }).then((r) => r.json()).then((j) => setRemote(j.items ?? [])).catch(() => {});
    }, 150);
    return () => { clearTimeout(t); ac.abort(); };
  }, [q, open]);

  const items = useMemo(() => {
    const base: Item[] = [
      { label: "New project", hint: "Action", href: "/projects/new" },
      ...nav.map((n) => ({ label: n.label, hint: "Go to", href: n.href })),
      ...projects.map((p) => ({ label: p.title, hint: "Project", href: `/projects/${p.id}` })),
    ];
    const f = q.trim().toLowerCase();
    return [...(f ? base.filter((b) => b.label.toLowerCase().includes(f)) : base), ...remote].slice(0, 30);
  }, [q, nav, projects, remote]);

  if (!open) return null;
  const go = (it?: Item) => { if (it) { router.push(it.href); close(); } };
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 pt-[12vh]" onClick={close}>
      <div
        role="dialog" aria-modal="true" aria-label="Search Atlas"
        className="fade-in mx-4 w-full max-w-[560px] overflow-hidden rounded-lg border border-line bg-panel shadow-2xl"
        onClick={(e) => e.stopPropagation()}
        // The box is the only stop: Tab stays here instead of wandering into the page behind.
        onKeyDown={(e) => { if (e.key === "Tab") { e.preventDefault(); input.current?.focus(); } if (e.key === "Escape") { e.preventDefault(); close(); } }}
      >
        <input
          ref={input} value={q} placeholder="Search projects, contacts, conversations…" className="h-11 w-full border-b border-line bg-transparent px-4 text-sm outline-none"
          role="combobox" aria-label="Search Atlas" aria-expanded={items.length > 0} aria-controls="palette-results" aria-autocomplete="list"
          aria-activedescendant={items[i] ? `palette-${i}` : undefined}
          onChange={(e) => { setQ(e.target.value); setI(0); }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") { e.preventDefault(); setI((x) => Math.min(x + 1, items.length - 1)); }
            if (e.key === "ArrowUp") { e.preventDefault(); setI((x) => Math.max(x - 1, 0)); }
            if (e.key === "Enter") go(items[i]);
          }}
        />
        <ul id="palette-results" role="listbox" aria-label="Results" className="max-h-[50vh] overflow-y-auto py-1">
          {items.map((it, k) => (
            <li
              key={it.href + k} id={`palette-${k}`} role="option" aria-selected={k === i}
              onMouseEnter={() => setI(k)} onClick={() => go(it)}
              className={`flex w-full cursor-pointer items-center justify-between px-4 py-2 text-left text-[13px] ${k === i ? "bg-accent-soft" : ""}`}
            >
              <span className="truncate">{it.label}</span>
              <span className="ml-3 shrink-0 text-xs text-muted">{it.hint}</span>
            </li>
          ))}
          {!items.length && <li role="presentation" className="px-4 py-6 text-center text-xs text-muted">No results</li>}
        </ul>
      </div>
    </div>
  );
}
