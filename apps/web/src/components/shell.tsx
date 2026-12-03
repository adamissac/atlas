"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Bell, CheckCircle2, FileText, FolderKanban, Home, Inbox, LogOut, Menu, MessageCircle, Moon, Search, Settings, Sun, Users, X } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { logoutAction } from "@/app/actions";
import { cn, Dot } from "./ui";
import { CommandPalette } from "./command-palette";
import { ProjectAssistant } from "./project-assistant";

/** Six places for daily work. Connections, profile and history live under Settings. */
const NAV: { href: string; label: string; icon: ReactNode; countKey?: string }[] = [
  { href: "/", label: "Home", icon: <Home size={16} /> },
  { href: "/approvals", label: "Approvals", icon: <CheckCircle2 size={16} />, countKey: "awaiting_approval" },
  { href: "/inbox", label: "Inbox", icon: <Inbox size={16} />, countKey: "unassigned_threads" },
  { href: "/projects", label: "Projects", icon: <FolderKanban size={16} /> },
  { href: "/contacts", label: "Contacts", icon: <Users size={16} /> },
  { href: "/files", label: "Files", icon: <FileText size={16} /> },
  { href: "/settings", label: "Settings", icon: <Settings size={16} /> },
];
const SETTINGS_PATHS = ["/settings", "/integrations", "/profile", "/activity"];
const isActive = (href: string, path: string) =>
  href === "/" ? path === "/" : href === "/settings" ? SETTINGS_PATHS.some((p) => path.startsWith(p)) : path.startsWith(href);

export interface ShellStatus {
  macOnline: boolean;
  cloudOnline: boolean;
  providerLabel: string;
  providerOk: boolean;
  counts: Record<string, number>;
  projects: { id: string; title: string }[];
}

export function Shell({ children, productName, workspace, status }: { children: ReactNode; productName: string; workspace: string; status: ShellStatus }) {
  const path = usePathname();
  const [dark, setDark] = useState(true);
  const [palette, setPalette] = useState(false);
  const [menu, setMenu] = useState(false);
  const [assistant, setAssistant] = useState(false);
  const activeProject = path.match(/^\/projects\/([^/]+)/)?.[1];
  useEffect(() => setDark(document.documentElement.classList.contains("dark")), []);
  useEffect(() => setMenu(false), [path]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setPalette((p) => !p); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const toggleTheme = () => {
    const next = !dark;
    setDark(next);
    document.documentElement.classList.toggle("dark", next);
    document.cookie = `atlas_theme=${next ? "dark" : "light"}; path=/; max-age=31536000; samesite=lax`;
  };
  const running = status.macOnline && status.cloudOnline ? "Mac and cloud running" : status.cloudOnline ? "Mac off, cloud running" : status.macOnline ? "Mac running" : "Nothing is running";
  const unread = status.counts.unread_notifications > 0;
  const iconBtn = "relative grid size-9 place-items-center rounded-md text-muted hover:bg-panel-2 hover:text-fg";

  const nav = (
    <>
      <nav className="flex-1 overflow-y-auto px-2 py-2">
        {NAV.map((it) => {
          const active = isActive(it.href, path);
          const count = it.countKey ? status.counts[it.countKey] : 0;
          return (
            <Link key={it.href} href={it.href} aria-current={active ? "page" : undefined}
              className={cn("mb-0.5 flex h-11 items-center gap-3 rounded-md px-3 text-[15px] md:h-8 md:px-2 md:text-[13px]", active ? "bg-panel-2 font-medium text-fg" : "text-muted hover:bg-panel-2 hover:text-fg")}>
              {it.icon}
              {it.label}
              {count > 0 && <span className={cn("ml-auto tabular-nums", it.href === "/approvals" ? "font-medium text-accent" : "text-muted")}>{count}</span>}
            </Link>
          );
        })}
      </nav>
      <div className="border-t border-line px-4 py-3 text-xs">
        <Link href="/settings#diagnostics" className="flex h-6 items-center gap-2 text-muted hover:text-fg">
          <Dot tone={status.macOnline ? "ok" : status.cloudOnline ? "warn" : "err"} /> {running}
        </Link>
        <Link href="/integrations" className="flex h-6 items-center gap-2 text-muted hover:text-fg">
          <Dot tone={status.providerOk ? "ok" : "warn"} /> {status.providerLabel}
        </Link>
        <div className="-mx-2 mt-2 flex items-center gap-1">
          <button onClick={toggleTheme} className={iconBtn} title="Switch light or dark">{dark ? <Sun size={16} /> : <Moon size={16} />}</button>
          <form action={logoutAction} className="ml-auto"><button className={iconBtn} title="Sign out"><LogOut size={16} /></button></form>
        </div>
      </div>
    </>
  );

  return (
    <div className="flex min-h-screen flex-col md:flex-row">
      {/* Phone: top bar */}
      <header className="sticky top-0 z-30 flex h-12 items-center gap-1 border-b border-line bg-panel px-4 md:hidden">
        <Link href="/" className="mr-auto text-[15px] font-semibold">{productName}</Link>
        <button onClick={() => { setMenu(false); setAssistant((x) => !x); }} className={iconBtn} title="Ask Atlas" aria-label="Ask Atlas" aria-expanded={assistant}><MessageCircle size={18} /></button>
        <button onClick={() => setPalette(true)} className={iconBtn} title="Search"><Search size={18} /></button>
        <Link href="/activity?view=notifications" className={iconBtn} title="Notifications"><Bell size={18} />{unread && <span className="absolute top-2 right-2 size-2 rounded-full bg-accent" />}</Link>
      </header>

      {/* Desktop: sidebar */}
      <aside className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col border-r border-line bg-panel md:flex">
        <div className="flex items-center gap-2 px-4 pt-4 pb-2">
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-semibold">{productName}</div>
            <div className="truncate text-xs text-muted">{workspace}</div>
          </div>
          <Link href="/activity?view=notifications" className={iconBtn} title="Notifications"><Bell size={16} />{unread && <span className="absolute top-2 right-2 size-2 rounded-full bg-accent" />}</Link>
        </div>
        <div className="px-3 pb-1">
          <button onClick={() => setPalette(true)} className="flex h-8 w-full items-center gap-2 rounded-md border border-line px-2 text-[13px] text-muted hover:text-fg">
            <Search size={14} /> Search <kbd className="ml-auto rounded border border-line px-1 font-mono text-[11px]">⌘K</kbd>
          </button>
        </div>
        <div className="px-3 pb-2"><button type="button" onClick={() => setAssistant((x) => !x)} aria-expanded={assistant} className="flex h-9 w-full items-center gap-2 rounded-md border border-line px-2 text-sm hover:bg-panel-2"><MessageCircle size={16} /> Ask Atlas</button></div>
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
        <div className="mx-auto max-w-[1280px] px-4 py-5 md:px-8 md:py-7">{children}</div>
      </main>

      {assistant && <ProjectAssistant projects={status.projects} activeProject={activeProject} onClose={() => setAssistant(false)} />}

      {/* Phone: bottom bar */}
      <nav className="fixed inset-x-0 bottom-0 z-50 grid grid-cols-5 border-t border-line bg-panel pb-[env(safe-area-inset-bottom)] md:hidden">
        {NAV.slice(0, 4).map((it) => {
          const active = !menu && isActive(it.href, path);
          const count = it.countKey ? status.counts[it.countKey] : 0;
          return (
            <Link key={it.href} href={it.href} aria-current={active ? "page" : undefined} className={cn("relative flex h-14 flex-col items-center justify-center gap-1 text-[11px]", active ? "font-medium text-fg" : "text-muted")}>
              <span className="relative">{it.icon}{count > 0 && <span className="absolute -top-1 -right-2 size-2 rounded-full bg-accent" />}</span>
              {it.label}
            </Link>
          );
        })}
        <button onClick={() => setMenu((m) => !m)} className={cn("flex h-14 flex-col items-center justify-center gap-1 text-[11px]", menu ? "font-medium text-fg" : "text-muted")}>
          <Menu size={16} /> More
        </button>
      </nav>

      <CommandPalette open={palette} onClose={() => setPalette(false)} projects={status.projects} nav={NAV.map((i) => ({ href: i.href, label: i.label }))} />
    </div>
  );
}
