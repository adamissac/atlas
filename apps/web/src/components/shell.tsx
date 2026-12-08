"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Bell, FolderKanban, Home, Inbox, Library, ListChecks, LogOut, Mail, Menu, MessageCircle, Moon, PanelLeftClose, PanelLeftOpen, Plus, Search, Settings, Sun, X } from "lucide-react";
import { Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { logoutAction } from "@/app/actions";
import { cn, Dot } from "./ui";
import { AskAtlas } from "./ask-atlas";
import { CommandPalette } from "./command-palette";

/** Six places (Tasks joined in Atlas 2). Approvals live in Inbox; people, files and memory in Library; connections and history in Settings. */
const NAV: { href: string; label: string; icon: ReactNode; also: string[]; countKey?: string }[] = [
  { href: "/", label: "Home", icon: <Home size={16} />, also: [] },
  { href: "/projects", label: "Outreach", icon: <FolderKanban size={16} />, also: [] },
  { href: "/tasks", label: "Tasks", icon: <ListChecks size={16} />, also: [] },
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
  /** The mailbox Atlas writes from (the first connected one), so it's clear whose Atlas this is. */
  mailbox?: string | null;
  projects: { id: string; title: string; working: boolean }[];
}

export function Shell({ children, productName, workspace, status, slimNav = false }: { children: ReactNode; productName: string; workspace: string; status: ShellStatus; slimNav?: boolean }) {
  const path = usePathname();
  const [dark, setDark] = useState(true);
  const [palette, setPalette] = useState(false);
  const [menu, setMenu] = useState(false);
  const [ask, setAsk] = useState(false);
  const [prefill, setPrefill] = useState<{ text: string; n: number } | undefined>();
  // Read from a cookie on the server, so a narrow sidebar never flashes wide on load.
  const [slim, setSlim] = useState(slimNav);
  // Where focus was when Ask Atlas opened, so closing it puts the person back where they were.
  const opener = useRef<HTMLElement | null>(null);
  const askButton = useRef<HTMLButtonElement>(null);
  const moreButton = useRef<HTMLButtonElement>(null);
  useEffect(() => setDark(document.documentElement.classList.contains("dark")), []);
  const toggleSlim = () => {
    const next = !slim;
    setSlim(next);
    document.cookie = `atlas_nav=${next ? "slim" : "full"}; path=/; max-age=31536000; samesite=lax`;
  };
  // Ask Atlas stays the way you left it, on wide screens only (on a phone it would cover the page).
  const askOpen = useRef(false);
  const toggleAsk = useCallback((open?: boolean) => {
    const cur = askOpen.current;
    const next = open ?? !cur;
    localStorage.setItem("atlas:ask", next ? "1" : "0");
    if (next === cur) return;
    askOpen.current = next;
    if (next) {
      const el = document.activeElement;
      opener.current = el instanceof HTMLElement && el !== document.body ? el : null;
    } else {
      const back = opener.current;
      opener.current = null;
      // After the panel is gone; to the sidebar button if what had focus went away meanwhile.
      requestAnimationFrame(() => {
        if (back?.isConnected && back.offsetParent !== null) back.focus();
        else if (askButton.current?.offsetParent) askButton.current.focus();
      });
    }
    setAsk(next);
  }, []);
  useEffect(() => { if (localStorage.getItem("atlas:ask") === "1" && window.matchMedia("(min-width: 1100px)").matches) toggleAsk(true); }, [toggleAsk]);
  const newEmail = () => { setMenu(false); setPrefill((p) => ({ text: "Write an email to ", n: (p?.n ?? 0) + 1 })); toggleAsk(true); };
  useEffect(() => setMenu(false), [path]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      if (e.key.toLowerCase() === "k") { e.preventDefault(); setPalette((p) => !p); }
      if (e.key.toLowerCase() === "j") { e.preventDefault(); toggleAsk(); }
    };
    // Any page can ask for the panel: window.dispatchEvent(new Event("atlas:ask")), or a CustomEvent with { text } to start the message.
    const onAsk = (e: Event) => {
      const text = (e as CustomEvent<{ text?: string } | undefined>).detail?.text;
      if (text) setPrefill((p) => ({ text, n: (p?.n ?? 0) + 1 }));
      toggleAsk(true);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("atlas:ask", onAsk);
    return () => { window.removeEventListener("keydown", onKey); window.removeEventListener("atlas:ask", onAsk); };
  }, [toggleAsk]);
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
  const row = cn("mb-0.5 flex h-11 items-center gap-3 rounded-md px-3 text-[15px] md:h-8 md:px-2 md:text-[13px]", slim && "md:justify-center md:px-0");
  // Slim sidebar: icons only, names on hover and for screen readers.
  const hide = slim ? "md:sr-only" : "";

  const nav = (
    <>
      <nav className="flex-1 overflow-y-auto px-2 py-2">
        {NAV.map((it) => {
          const active = isActive(it, path);
          const count = it.countKey ? status.counts[it.countKey] : 0;
          return (
            <Link key={it.href} href={it.href} aria-current={active ? "page" : undefined} title={slim ? it.label : undefined}
              className={cn(row, "relative", active ? "bg-panel-2 font-medium text-fg" : "text-muted hover:bg-panel-2 hover:text-fg")}>
              {it.icon}
              <span className={hide}>{it.label}</span>
              {count > 0 && (slim
                ? <span className="absolute top-0 right-0 hidden min-w-4 rounded-full bg-accent px-1 text-center text-[10px] leading-4 font-medium tabular-nums text-accent-fg md:block">{count}</span>
                : null)}
              {it.href === "/inbox" && status.counts.inbox_unread > 0 && (
                <span className={cn("ml-auto text-xs tabular-nums text-muted", slim && "md:hidden")} title={`${status.counts.inbox_unread} unread`}>{status.counts.inbox_unread} new</span>
              )}
              {count > 0 && <span className={cn("font-medium tabular-nums text-accent", !(it.href === "/inbox" && status.counts.inbox_unread > 0) && "ml-auto", slim && "md:hidden")} title={`${count} need you`}>{count}</span>}
              {count > 0 && <span className="sr-only"> need you</span>}
            </Link>
          );
        })}
        {status.projects.length > 0 && (
          <div className={cn("mt-6", slim && "md:hidden")}>
            <div className="mb-2 px-3 text-xs text-muted md:px-2">Your projects</div>
            {status.projects.slice(0, 6).map((p) => (
              <Link key={p.id} href={`/projects/${p.id}`} className={cn(row, path.startsWith(`/projects/${p.id}`) ? "bg-panel-2 text-fg" : "text-muted hover:bg-panel-2 hover:text-fg")}>
                <Dot tone={p.working ? "ok" : "neutral"} label={p.working ? "Working now:" : undefined} /><span className="truncate">{p.title}</span>
              </Link>
            ))}
          </div>
        )}
      </nav>
      <div className={cn("border-t border-line px-4 py-2 text-xs", slim && "md:px-2")}>
        {blocker && <Link href={blocker.href} title={blocker.text} className={cn("flex h-7 items-center gap-2 text-muted hover:text-fg", slim && "md:justify-center")}><Dot tone="warn" /> <span className={hide}>{blocker.text}</span></Link>}
        <div className={cn("-mx-2 flex items-center gap-1", slim && "md:mx-0 md:flex-col")}>
          <Link href="/activity?view=notifications" className={iconBtn} title="Notifications" aria-label={unread ? "Notifications, some unread" : "Notifications"}><Bell size={16} />{unread && <span className="absolute top-2 right-2 size-2 rounded-full bg-accent" />}</Link>
          <button type="button" onClick={toggleTheme} className={iconBtn} title="Switch light or dark" aria-label={dark ? "Use light colors" : "Use dark colors"}>{dark ? <Sun size={16} /> : <Moon size={16} />}</button>
          <form action={logoutAction} className={cn("ml-auto", slim && "md:ml-0")} onSubmit={() => Object.keys(localStorage).filter((k) => k.startsWith("atlas:")).forEach((k) => localStorage.removeItem(k))}><button className={iconBtn} title="Sign out" aria-label="Sign out"><LogOut size={16} /></button></form>
        </div>
      </div>
    </>
  );

  return (
    <div className="flex min-h-screen flex-col md:flex-row">
      <a href="#main" className="sr-only z-[60] rounded-md bg-accent px-3 py-2 text-sm text-accent-fg focus:not-sr-only focus:fixed focus:top-2 focus:left-2">Skip to content</a>
      {/* Phone: top bar */}
      <header className="sticky top-0 z-30 flex h-12 items-center gap-1 border-b border-line bg-panel px-4 md:hidden">
        <Link href="/" className="mr-auto text-[15px] font-semibold">{productName}</Link>
        <button type="button" onClick={newEmail} className={iconBtn} title="New email" aria-label="New email"><Mail size={18} /></button>
        <button type="button" onClick={() => setPalette(true)} className={iconBtn} title="Search" aria-label="Search"><Search size={18} /></button>
        <Link href="/activity?view=notifications" className={iconBtn} title="Notifications" aria-label={unread ? "Notifications, some unread" : "Notifications"}><Bell size={18} />{unread && <span className="absolute top-2 right-2 size-2 rounded-full bg-accent" />}</Link>
      </header>

      {/* Desktop: sidebar */}
      <aside aria-label="Sidebar" className={cn("sticky top-0 hidden h-screen shrink-0 flex-col border-r border-line bg-panel md:flex", slim ? "w-14" : "w-56")}>
        <div className={cn("flex items-start gap-1 pt-4 pb-3", slim ? "flex-col items-center px-2" : "px-4")}>
          <div className={cn("min-w-0 flex-1", slim && "sr-only")}>
            <div className="truncate text-sm font-semibold">{productName}</div>
            <div className="truncate text-xs text-muted" title={status.mailbox ? `${workspace} · writes from ${status.mailbox}` : workspace}>
              {status.mailbox ?? workspace}
            </div>
            {!status.mailbox && <Link href="/integrations" className="text-xs text-accent hover:underline">Connect a mailbox</Link>}
          </div>
          <button type="button" onClick={toggleSlim} aria-label={slim ? "Show the full sidebar" : "Make the sidebar narrow"} aria-pressed={slim} title={slim ? "Wider sidebar" : "Narrow sidebar"}
            className="-mt-1 -mr-2 grid size-8 shrink-0 place-items-center rounded-md text-muted hover:bg-panel-2 hover:text-fg">
            {slim ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
          </button>
        </div>
        <div className={cn("space-y-2 pb-2", slim ? "px-2" : "px-3")}>
          <button type="button" onClick={newEmail} title={slim ? "New email (no project needed)" : "Write one email, no project needed"} aria-label="New email"
            className={cn("flex h-8 w-full items-center gap-2 rounded-md border border-line text-[13px] hover:bg-panel-2", slim ? "justify-center px-0" : "px-2")}>
            <Mail size={14} /> <span className={hide}>New email</span>
          </button>
          <Link href="/projects/new" title={slim ? "New project" : "Ongoing work over many people"} aria-label="New project"
            className={cn("flex h-8 w-full items-center gap-2 rounded-md border border-line text-[13px] hover:bg-panel-2", slim ? "justify-center px-0" : "px-2")}>
            <Plus size={14} /> <span className={hide}>New project</span>
          </Link>
          <button ref={askButton} type="button" onClick={() => toggleAsk()} aria-expanded={ask} aria-keyshortcuts="Meta+J Control+J" title={slim ? "Ask Atlas (⌘J)" : undefined}
            className={cn("flex h-8 w-full items-center gap-2 rounded-md border text-[13px] hover:bg-panel-2", ask ? "border-accent" : "border-line", slim ? "justify-center px-0" : "px-2")}>
            <MessageCircle size={14} /> <span className={hide}>Ask Atlas</span> <kbd className={cn("ml-auto rounded border border-line px-1 font-mono text-[11px] text-muted", slim && "hidden")}>⌘J</kbd>
          </button>
          <button type="button" onClick={() => setPalette(true)} aria-keyshortcuts="Meta+K Control+K" title={slim ? "Search (⌘K)" : undefined}
            className={cn("flex h-8 w-full items-center gap-2 rounded-md text-[13px] text-muted hover:bg-panel-2 hover:text-fg", slim ? "justify-center px-0" : "px-2")}>
            <Search size={14} /> <span className={hide}>Search</span> <kbd className={cn("ml-auto rounded border border-line px-1 font-mono text-[11px]", slim && "hidden")}>⌘K</kbd>
          </button>
        </div>
        {nav}
      </aside>

      {/* Phone: full menu */}
      {menu && (
        <div role="dialog" aria-modal="true" aria-label="Menu" className="fixed inset-0 z-40 flex flex-col bg-panel pb-16 md:hidden"
          onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); setMenu(false); moreButton.current?.focus(); } }}>
          <div className="flex h-12 items-center border-b border-line px-4">
            <span className="mr-auto text-[15px] font-semibold">{workspace}</span>
            <button type="button" autoFocus onClick={() => { setMenu(false); moreButton.current?.focus(); }} className={iconBtn} title="Close menu" aria-label="Close menu"><X size={18} /></button>
          </div>
          {nav}
        </div>
      )}

      <main id="main" tabIndex={-1} className="min-w-0 flex-1 pb-20 outline-none md:pb-0">
        <div className="@container mx-auto max-w-[1180px] px-4 py-5 md:px-8 md:py-7">{children}</div>
      </main>

      {ask && <Suspense fallback={null}><AskAtlas projects={status.projects} prefill={prefill} onClose={() => toggleAsk(false)} /></Suspense>}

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
        <button type="button" onClick={() => { setMenu(false); toggleAsk(); }} aria-expanded={ask} className={cn("flex h-14 flex-col items-center justify-center gap-1 text-[11px]", ask ? "font-medium text-fg" : "text-muted")}>
          <MessageCircle size={16} /> Ask
        </button>
        <button ref={moreButton} type="button" onClick={() => { toggleAsk(false); setMenu((m) => !m); }} aria-expanded={menu} className={cn("flex h-14 flex-col items-center justify-center gap-1 text-[11px]", menu ? "font-medium text-fg" : "text-muted")}>
          <Menu size={16} /> More
        </button>
      </nav>

      <CommandPalette open={palette} onClose={() => setPalette(false)} projects={status.projects} nav={[...NAV.map((i) => ({ href: i.href, label: i.label })), { href: "/approvals", label: "Emails to approve" }, { href: "/files", label: "Files" }, { href: "/profile", label: "Memory" }]} />
    </div>
  );
}
