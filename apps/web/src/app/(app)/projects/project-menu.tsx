"use client";

import { MoreHorizontal } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { deleteProjectAction, runControlAction } from "@/app/actions";
import { ActionButton } from "@/components/action-form";

/** The ⋯ on a project's row: archive and delete, one click away from the list (an archived row has Unarchive beside it). */
export function ProjectMenu({ id, title, archived }: { id: string; title: string; archived: boolean }) {
  const [open, setOpen] = useState(false);
  // Placed against the window: the list's table scrolls sideways on small screens and would clip a menu inside it.
  const [at, setAt] = useState({ top: 0, right: 0 });
  const box = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); trigger.current?.focus(); } };
    const shut = () => setOpen(false);
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    window.addEventListener("resize", shut);
    window.addEventListener("scroll", shut, true);
    return () => {
      document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc);
      window.removeEventListener("resize", shut); window.removeEventListener("scroll", shut, true);
    };
  }, [open]);
  const item = "w-full [&_button]:w-full [&_button]:justify-start";
  return (
    <div ref={box} className="relative inline-block text-left">
      <button ref={trigger} type="button" aria-label={`More for ${title}`} aria-expanded={open} onClick={() => {
          const r = trigger.current!.getBoundingClientRect();
          setAt({ top: r.bottom + 4, right: window.innerWidth - r.right });
          setOpen((o) => !o);
        }}
        className="grid size-11 place-items-center rounded-md text-muted hover:bg-panel-2 hover:text-fg md:size-8">
        <MoreHorizontal size={16} />
      </button>
      {open && (
        <div style={{ top: at.top, right: at.right }} className="fixed z-30 flex w-44 flex-col rounded-md border border-line bg-panel p-1 shadow-lg">
          {!archived && <ActionButton action={runControlAction} hidden={{ projectId: id, op: "archive" }} variant="ghost" className={item}>Archive</ActionButton>}
          <ActionButton action={deleteProjectAction} hidden={{ projectId: id }} variant="ghost" className={`${item} [&_button]:text-err`}
            confirm={`Delete “${title}”?\n\nIts people, findings and emails (sent and unsent) are removed from Atlas. Emails already sent stay in your Gmail. This can't be undone.`}>
            Delete…
          </ActionButton>
        </div>
      )}
    </div>
  );
}
