"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Activity, BarChart3, Bell, BookOpen, Bot, CheckCircle2, FileText, FolderKanban, Inbox, LayoutDashboard, LogOut, Moon, Plug, Plus, Search,
  Send, Settings, Sun, UserRound, Users, Workflow } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { logoutAction } from "@/app/actions";
import { cn, Dot } from "./ui";
import { CommandPalette } from "./command-palette";

const NAV: { section: string; items: { href: string; label: string; icon: ReactNode; countKey?: string }[] }[] = [
  {
    section: "Workspace",
    items: [
      { href: "/", label: "Overview", icon: <LayoutDashboard size={15} /> },
      { href: "/projects", label: "Projects", icon: <FolderKanban size={15} /> },
      { href: "/inbox", label: "Unified Inbox", icon: <Inbox size={15} />, countKey: "unassigned_threads" },
      { href: "/contacts", label: "Contacts", icon: <Users size={15} /> },
      { href: "/research", label: "Research Library", icon: <BookOpen size={15} /> },
      { href: "/files", label: "File Library", icon: <FileText size={15} /> },
      { href: "/agents", label: "AI Agents", icon: <Bot size={15} /> },
    ],
  },
  {
    section: "Operations",
    items: [
      { href: "/outbox", label: "Outbox", icon: <Send size={15} /> },
      { href: "/approvals", label: "Approval Queue", icon: <CheckCircle2 size={15} />, countKey: "awaiting_approval" },
      { href: "/activity", label: "Activity Log", icon: <Activity size={15} /> },
      { href: "/analytics", label: "Analytics", icon: <BarChart3 size={15} /> },
      { href: "/automations", label: "Automations", icon: <Workflow size={15} /> },
    ],
  },
  {
    section: "Configuration",
    items: [
      { href: "/integrations", label: "Integrations", icon: <Plug size={15} /> },
      { href: "/profile", label: "User Profile", icon: <UserRound size={15} /> },
      { href: "/settings", label: "Settings", icon: <Settings size={15} /> },
    ],
  },
];

export interface ShellStatus {
  workerOnline: boolean;
  workerLastSeen: string | null;
  providerLabel: string;
  providerOk: boolean;
  counts: Record<string, number>;
  projects: { id: string; title: string }[];
}

export function Shell({ children, productName, workspace, status }: { children: ReactNode; productName: string; workspace: string; status: ShellStatus }) {
  const path = usePathname();
  const [dark, setDark] = useState(true);
  const [palette, setPalette] = useState(false);
  useEffect(() => setDark(document.documentElement.classList.contains("dark")), []);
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

  return (
    <div className="flex min-h-screen">
      <aside className="sticky top-0 flex h-screen w-60 shrink-0 flex-col border-r border-line bg-panel">
        <div className="flex items-center gap-2.5 px-4 pt-4 pb-3">
          <div className="grid size-7 place-items-center rounded-md bg-accent text-sm font-bold text-accent-fg">{productName[0]}</div>
          <div className="min-w-0">
            <div className="truncate text-[13px] font-semibold">{productName}</div>
            <div className="truncate text-[11px] text-muted">{workspace}</div>
          </div>
        </div>
        <div className="flex gap-1.5 px-3 pb-2">
          <button onClick={() => setPalette(true)} className="flex h-7 flex-1 items-center gap-2 rounded-md border border-line bg-panel-2 px-2 text-xs text-muted hover:text-fg">
            <Search size={13} /> Search <kbd className="ml-auto text-[10px]">⌘K</kbd>
          </button>
          <Link href="/projects/new" title="New project (N)" className="grid size-7 place-items-center rounded-md bg-accent text-accent-fg hover:opacity-90"><Plus size={15} /></Link>
        </div>
        <nav className="flex-1 overflow-y-auto px-2 pb-3">
          {NAV.map((g) => (
            <div key={g.section} className="mt-3">
              <div className="px-2 pb-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-muted/80">{g.section}</div>
              {g.items.map((it) => {
                const active = it.href === "/" ? path === "/" : path.startsWith(it.href);
                const count = it.countKey ? status.counts[it.countKey] : 0;
                return (
                  <Link key={it.href} href={it.href} className={cn("flex h-8 items-center gap-2.5 rounded-md px-2 text-[13px]", active ? "bg-accent-soft font-medium text-fg" : "text-muted hover:bg-panel-2 hover:text-fg")}>
                    <span className={active ? "text-accent" : ""}>{it.icon}</span>
                    {it.label}
                    {count > 0 && <span className="ml-auto rounded bg-panel-2 px-1.5 text-[10px] tabular-nums text-fg">{count}</span>}
                  </Link>
                );
              })}
            </div>
          ))}
        </nav>
        <div className="space-y-1.5 border-t border-line px-4 py-3 text-[11px]">
          <Link href="/agents" className="flex items-center gap-2 text-muted hover:text-fg">
            <Dot tone={status.workerOnline ? "ok" : "err"} pulse={status.workerOnline} />
            {status.workerOnline ? "Worker online" : status.workerLastSeen ? "Worker offline" : "No worker connected"}
          </Link>
          <Link href="/integrations" className="flex items-center gap-2 text-muted hover:text-fg">
            <Dot tone={status.providerOk ? "ok" : "warn"} /> {status.providerLabel}
          </Link>
          <div className="flex items-center gap-1 pt-1">
            <Link href="/activity?view=notifications" className="relative grid size-7 place-items-center rounded-md text-muted hover:bg-panel-2 hover:text-fg" title="Notifications">
              <Bell size={14} />
              {status.counts.unread_notifications > 0 && <span className="absolute top-1 right-1 size-1.5 rounded-full bg-accent" />}
            </Link>
            <button onClick={toggleTheme} className="grid size-7 place-items-center rounded-md text-muted hover:bg-panel-2 hover:text-fg" title="Toggle theme">{dark ? <Sun size={14} /> : <Moon size={14} />}</button>
            <form action={logoutAction} className="ml-auto"><button className="grid size-7 place-items-center rounded-md text-muted hover:bg-panel-2 hover:text-fg" title="Sign out"><LogOut size={14} /></button></form>
          </div>
        </div>
      </aside>
      <main className="min-w-0 flex-1">
        <div className="mx-auto max-w-[1280px] px-8 py-7">{children}</div>
      </main>
      <CommandPalette open={palette} onClose={() => setPalette(false)} projects={status.projects} nav={NAV.flatMap((g) => g.items.map((i) => ({ href: i.href, label: i.label })))} />
    </div>
  );
}
