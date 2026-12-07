"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Bell, FolderKanban, Home, Inbox, Library, LogOut, Menu, MessageCircle, Moon, Plus, Search, Settings, Sun, X } from "lucide-react";
import { Suspense, useEffect, useState, type ReactNode } from "react";
import { logoutAction } from "@/app/actions";
import { cn, Dot } from "./ui";
import { AskAtlas } from "./ask-atlas";
import { CommandPalette } from "./command-palette";

/** Five places. Approvals live in Inbox; people, files and memory in Library; connections and history in Settings. */
const NAV: { href: string; label: string; icon: ReactNode; also: string[]; countKey?: string }[] = [
  { href: "/", label: "Home", icon: <Home size={16} />, also: [] },
  { href: "/projects", label: "Projects", icon: <FolderKanban size={16} />, also: [] },
  { href: "/inbox", label: "Inbox", icon: <Inbox size={16} />, also: ["/approvals"], countKey: "inbox" },
  { href: "/contacts", label: "Library", icon: <Library size={16} />, also: ["/files", "/profile"] },
  { href: "/settings", label: "Settings", icon: <Settings size={16} />, also: ["/integrations", "/activity"] },
];
const isActive = (it: (typeof NAV)[number], path: string) => (it.href === "/" ? path === "/" : [it.href, ...it.also].some((p) => path.startsWith(p)));

export interface ShellStatus {
  macOnline: boolean;
  /** The Mac worker runs an older Atlas than this site. */
  macOutdated?: boolean;
  cloudOnline: boolean;
  providerOk: boolean;
  counts: Record<string, number>;
  projects: { id: string; title: string; working: boolean }[];
}

export function Shell({ children, productName, workspace, status }: { children: ReactNode; productName: string; workspace: string; status: ShellStatus }) {
  const path = usePathname();
  const [dark, setDark] = useState(true);
  const [palette, setPalette] = useState(false);
  const [menu, setMenu] = useState(false);
  const [ask, setAsk] = useState(false);
  useEffect(() => setDark(document.documentElement.classList.contains("dark")), []);
  // Ask Atlas stays the way you left it, on wide screens only (on a phone it would cover the page).
  useEffect(() => { if (localStorage.getItem("atlas:ask") === "1" && window.matchMedia("(min-width: 1100px)").matches) setAsk(true); }, []);
  const toggleAsk = (open?: boolean) => setAsk((cur) => { const next = open ?? !cur; localStorage.setItem("atlas:ask", next ? "1" : "0"); return next; });
  useEffect(() => setMenu(false), [path]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      if (e.key.toLowerCase() === "k") { e.preventDefault(); setPalette((p) => !p); }
      if (e.key.toLowerCase() === "j") { e.preventDefault(); toggleAsk(); }
    };
    const onAsk = () => toggleAsk(true); // any page can ask for the panel: window.dispatchEvent(new Event("atlas:ask"))
    window.addEventListener("keydown", onKey);
    window.addEventListener("atlas:ask", onAsk);
    return () => { window.removeEventListener("keydown", onKey); window.removeEventListener("atlas:ask", onAsk); };
  }, []);
  const toggleTheme = () => {
    const next = !dark;
    setDark(next);
    document.documentElement.classList.toggle("dark", next);
    document.cookie = `atlas_theme=${next ? "dark" : "light"}; path=/; max-age=31536000; samesite=lax`;
  };
  // One quiet line, and only when something actually stops work.
  const blocker = !status.providerOk ? { text: "AI isn't connected", href: "/integrations" }
    : !status.macOnline && !status.cloudOnline ? { text: "Atlas isn't running", href: "/settings#diagnostics" }
    : !status.macOnline ? { text: "Mac off: research waits", href: "/settings#diagnostics" }
    : status.macOutdated ? { text: "Mac needs ./atlas update", href: "/settings#diagnostics" } : null;
  const unread = status.counts.unread_notifications > 0;
  const iconBtn = "relative grid size-9 place-items-center rounded-md text-muted hover:bg-panel-2 hover:text-fg";
  const row = "mb-0.5 flex h-11 items-center gap-3 rounded-md px-3 text-[15px] md:h-8 md:px-2 md:text-[13px]";

  const nav = (
    <>
      <nav className="flex-1 overflow-y-auto px-2 py-2">
        {NAV.map((it) => {
          const active = isActive(it, path);
          const count = it.countKey ? status.counts[it.countKey] : 0;
          return (
            <Link key={it.href} href={it.href} aria-current={active ? "page" : undefined} className={cn(row, active ? "bg-panel-2 font-medium text-fg" : "text-muted hover:bg-panel-2 hover:text-fg")}>
              {it.icon}
              {it.label}
              {count > 0 && <span className="ml-auto font-medium tabular-nums text-accent">{count}</span>}
            </Link>
          );
        })}
        {status.projects.length > 0 && (
          <div className="mt-6">
            <div className="mb-2 px-3 text-xs text-muted md:px-2">Your projects</div>
            {status.projects.slice(0, 6).map((p) => (
              <Link key={p.id} href={`/projects/${p.id}`} className={cn(row, path.startsWith(`/projects/${p.id}`) ? "bg-panel-2 text-fg" : "text-muted hover:bg-panel-2 hover:text-fg")}>
                <Dot tone={p.working ? "ok" : "neutral"} /><span className="truncate">{p.title}</span>
              </Link>
            ))}
          </div>
        )}
      </nav>
      <div className="border-t border-line px-4 py-2 text-xs">
        {blocker && <Link href={blocker.href} className="flex h-7 items-center gap-2 text-muted hover:text-fg"><Dot tone="warn" /> {blocker.text}</Link>}
        <div className="-mx-2 flex items-center gap-1">
          <Link href="/activity?view=notifications" className={iconBtn} title="Notifications"><Bell size={16} />{unread && <span className="absolute top-2 right-2 size-2 rounded-full bg-accent" />}</Link>
          <button onClick={toggleTheme} className={iconBtn} title="Switch light or dark">{dark ? <Sun size={16} /> : <Moon size={16} />}</button>
          <form action={logoutAction} className="ml-auto" onSubmit={() => Object.keys(localStorage).filter((k) => k.startsWith("atlas:")).forEach((k) => localStorage.removeItem(k))}><button className={iconBtn} title="Sign out"><LogOut size={16} /></button></form>
        </div>
      </div>
    </>
  );

  return (
    <div className="flex min-h-screen flex-col md:flex-row">
      {/* Phone: top bar */}
      <header className="sticky top-0 z-30 flex h-12 items-center gap-1 border-b border-line bg-panel px-4 md:hidden">
        <Link href="/" className="mr-auto text-[15px] font-semibold">{productName}</Link>
        <button onClick={() => setPalette(true)} className={iconBtn} title="Search"><Search size={18} /></button>
        <Link href="/activity?view=notifications" className={iconBtn} title="Notifications"><Bell size={18} />{unread && <span className="absolute top-2 right-2 size-2 rounded-full bg-accent" />}</Link>
      </header>

      {/* Desktop: sidebar */}
      <aside className="sticky top-0 hidden h-screen w-56 shrink-0 flex-col border-r border-line bg-panel md:flex">
        <div className="px-4 pt-4 pb-3">
          <div className="truncate text-sm font-semibold">{productName}</div>
          <div className="truncate text-xs text-muted">{workspace}</div>
        </div>
        <div className="space-y-2 px-3 pb-2">
          <Link href="/projects/new" className="flex h-8 items-center gap-2 rounded-md border border-line px-2 text-[13px] hover:bg-panel-2"><Plus size={14} /> New project</Link>
          <button onClick={() => toggleAsk()} aria-expanded={ask} className={cn("flex h-8 w-full items-center gap-2 rounded-md border px-2 text-[13px] hover:bg-panel-2", ask ? "border-accent" : "border-line")}>
            <MessageCircle size={14} /> Ask Atlas <kbd className="ml-auto rounded border border-line px-1 font-mono text-[11px] text-muted">⌘J</kbd>
          </button>
          <button onClick={() => setPalette(true)} className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-[13px] text-muted hover:bg-panel-2 hover:text-fg">
            <Search size={14} /> Search <kbd className="ml-auto rounded border border-line px-1 font-mono text-[11px]">⌘K</kbd>
          </button>
        </div>
        {nav}
      </aside>

      {/* Phone: full menu */}
      {menu && (
        <div className="fixed inset-0 z-40 flex flex-col bg-panel pb-16 md:hidden">
          <div className="flex h-12 items-center border-b border-line px-4">
            <span className="mr-auto text-[15px] font-semibold">{workspace}</span>
            <button onClick={() => setMenu(false)} className={iconBtn} title="Close menu"><X size={18} /></button>
          </div>
          {nav}
        </div>
      )}

      <main className="min-w-0 flex-1 pb-20 md:pb-0">
        <div className="@container mx-auto max-w-[1180px] px-4 py-5 md:px-8 md:py-7">{children}</div>
      </main>

      {ask && <Suspense fallback={null}><AskAtlas projects={status.projects} onClose={() => toggleAsk(false)} /></Suspense>}

      {/* Phone: bottom bar */}
      <nav className="fixed inset-x-0 bottom-0 z-50 grid grid-cols-5 border-t border-line bg-panel pb-[env(safe-area-inset-bottom)] md:hidden">
        {NAV.slice(0, 3).map((it) => {
          const active = !menu && !ask && isActive(it, path);
          const count = it.countKey ? status.counts[it.countKey] : 0;
          return (
            <Link key={it.href} href={it.href} onClick={() => toggleAsk(false)} aria-current={active ? "page" : undefined} className={cn("flex h-14 flex-col items-center justify-center gap-1 text-[11px]", active ? "font-medium text-fg" : "text-muted")}>
              <span className="relative">{it.icon}{count > 0 && <span className="absolute -top-1 -right-2 size-2 rounded-full bg-accent" />}</span>
              {it.label}
            </Link>
          );
        })}
        <button onClick={() => { setMenu(false); toggleAsk(); }} aria-expanded={ask} className={cn("flex h-14 flex-col items-center justify-center gap-1 text-[11px]", ask ? "font-medium text-fg" : "text-muted")}>
          <MessageCircle size={16} /> Ask
        </button>
        <button onClick={() => { toggleAsk(false); setMenu((m) => !m); }} className={cn("flex h-14 flex-col items-center justify-center gap-1 text-[11px]", menu ? "font-medium text-fg" : "text-muted")}>
          <Menu size={16} /> More
        </button>
      </nav>

      <CommandPalette open={palette} onClose={() => setPalette(false)} projects={status.projects} nav={[...NAV.map((i) => ({ href: i.href, label: i.label })), { href: "/approvals", label: "Emails to approve" }, { href: "/files", label: "Files" }, { href: "/profile", label: "Memory" }]} />
    </div>
  );
}
