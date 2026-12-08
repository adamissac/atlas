import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";

export function cn(...c: (string | false | null | undefined)[]) {
  return c.filter(Boolean).join(" ");
}

type Variant = "primary" | "secondary" | "ghost" | "danger";
const variants: Record<Variant, string> = {
  primary: "bg-accent text-accent-fg hover:opacity-90",
  secondary: "bg-panel-2 text-fg border border-line hover:border-muted/50",
  ghost: "text-muted hover:text-fg hover:bg-panel-2",
  danger: "bg-err/10 text-err border border-err/30 hover:bg-err/20",
};
const btn = "inline-flex items-center justify-center gap-1.5 rounded-md text-[13px] font-medium h-11 md:h-8 px-3 transition-colors disabled:opacity-50 disabled:pointer-events-none whitespace-nowrap";

export function Button({ variant = "secondary", className, ...p }: ComponentProps<"button"> & { variant?: Variant }) {
  return <button className={cn(btn, variants[variant], className)} {...p} />;
}
export function ButtonLink({ variant = "secondary", className, ...p }: ComponentProps<typeof Link> & { variant?: Variant }) {
  return <Link className={cn(btn, variants[variant], className)} {...p} />;
}

export function Card({ className, ...p }: ComponentProps<"div">) {
  return <div className={cn("rounded-lg border border-line bg-panel", className)} {...p} />;
}
/** A card is a section of the page: its title is an h2 unless it sits under another section heading. */
export function CardHeader({ title, action, sub, level = 2 }: { title: ReactNode; action?: ReactNode; sub?: ReactNode; level?: 2 | 3 }) {
  const H = level === 2 ? "h2" : "h3";
  return (
    <div className="flex items-start justify-between gap-3 border-b border-line px-4 py-3">
      <div>
        <H className="text-sm font-semibold">{title}</H>
        {sub && <p className="mt-0.5 text-xs text-muted">{sub}</p>}
      </div>
      {action}
    </div>
  );
}

export function PageHeader({ title, sub, actions, crumb }: { title: string; sub?: ReactNode; actions?: ReactNode; crumb?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div>
        {crumb && <div className="mb-1 text-xs text-muted">{crumb}</div>}
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {sub && <p className="mt-1 text-[13px] text-muted">{sub}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

const tones = {
  neutral: "bg-panel-2 text-muted border-line",
  ok: "bg-ok/10 text-ok border-ok/25",
  warn: "bg-warn/10 text-warn border-warn/25",
  err: "bg-err/10 text-err border-err/25",
  accent: "bg-accent-soft text-accent border-accent/25",
};
export type Tone = keyof typeof tones;
export function Badge({ tone = "neutral", children, className }: { tone?: Tone; children: ReactNode; className?: string }) {
  return <span className={cn("inline-flex items-center gap-1 rounded border px-1.5 py-px text-xs font-medium whitespace-nowrap", tones[tone], className)}>{children}</span>;
}
/** A colored dot. Pass label when the color is the only thing saying it (screen readers hear the label). */
export function Dot({ tone = "neutral", label }: { tone?: Tone; label?: string }) {
  const c = { neutral: "bg-muted", ok: "bg-ok", warn: "bg-warn", err: "bg-err", accent: "bg-accent" }[tone];
  return <><span aria-hidden className={cn("inline-block size-2 shrink-0 rounded-full", c)} />{label && <span className="sr-only">{label}</span>}</>;
}

// text-base on phones: iOS zooms the page when a focused field has text under 16px
export const inputCls = "w-full rounded-md border border-line bg-panel px-2.5 py-1.5 text-base md:text-[13px] outline-none placeholder:text-muted/70 focus:border-accent focus:ring-1 focus:ring-accent aria-[invalid=true]:border-err";
/** A field is full width unless the caller gives it a width. */
const ctl = (c?: string) => (c && /(^|\s|:)w-/.test(c) ? inputCls.replace("w-full ", "") : inputCls);
export function Input(p: ComponentProps<"input">) {
  return <input {...p} className={cn(ctl(p.className), "h-11 md:h-8", p.className)} />;
}
export function Textarea(p: ComponentProps<"textarea">) {
  return <textarea {...p} className={cn(ctl(p.className), "leading-relaxed", p.className)} />;
}
export function Select(p: ComponentProps<"select">) {
  return <select {...p} className={cn(ctl(p.className), "h-11 md:h-8 pr-6", p.className)} />;
}
export function Field({ label, hint, children, className }: { label: string; hint?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <label className={cn("block", className)}>
      <span className="mb-1 block text-xs font-medium text-muted">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-muted">{hint}</span>}
    </label>
  );
}

export function Empty({ icon, title, children, action }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-12 text-center">
      {icon && <div className="mb-3 text-muted">{icon}</div>}
      <p className="text-[13px] font-medium">{title}</p>
      {children && <div className="mt-1 max-w-md text-xs text-muted">{children}</div>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

/** A row of plain figures, each a link to where that number lives. */
export function StatStrip({ items }: { items: { label: string; value: ReactNode; href: string }[] }) {
  return (
    <Card className={cn("grid gap-px overflow-hidden bg-line", items.length > 3 ? "grid-cols-2 md:grid-cols-4" : "grid-cols-3")}>
      {items.map((it) => (
        <Link key={it.label} href={it.href} className="bg-panel px-4 py-3 hover:bg-panel-2">
          <div className="truncate text-xs text-muted">{it.label}</div>
          <div className="mt-1 text-2xl font-semibold tabular-nums">{it.value}</div>
        </Link>
      ))}
    </Card>
  );
}

/** A list beside the thing picked from it. On a phone you see the list, then the picked thing with a way back. */
export function Split({ list, detail, picked, back, cols = "lg:grid-cols-[320px_minmax(0,1fr)]", byWidth }: {
  list: ReactNode; detail?: ReactNode; picked: boolean; back: string; cols?: string;
  /** Side by side only when the content area is wide enough (so the detail keeps its width when Ask Atlas is open). */
  byWidth?: boolean;
}) {
  if (!detail) return <>{list}</>;
  return (
    <div className={cn("grid items-start gap-4", byWidth ? "@4xl:grid-cols-[300px_minmax(0,1fr)]" : cols)}>
      <div className={cn("min-w-0", picked && (byWidth ? "hidden @4xl:block" : "hidden lg:block"))}>{list}</div>
      <div className={cn("min-w-0", !picked && (byWidth ? "hidden @4xl:block" : "hidden lg:block"))}>
        <Link href={back} className={cn("mb-3 inline-flex h-11 items-center text-[13px] text-muted hover:text-fg", byWidth ? "@4xl:hidden" : "lg:hidden")}>← Back to list</Link>
        {detail}
      </div>
    </div>
  );
}

/** Switch between views of one list. */
export function Segments({ items }: { items: { href: string; label: string; active: boolean }[] }) {
  return (
    <div className="mb-4 flex gap-1 overflow-x-auto [scrollbar-width:none] text-[13px]">
      {items.map((it) => (
        <Link key={it.href} href={it.href} aria-current={it.active ? "page" : undefined} className={cn("flex h-11 shrink-0 items-center rounded-md px-3 md:h-8", it.active ? "bg-panel-2 font-medium text-fg" : "text-muted hover:text-fg")}>{it.label}</Link>
      ))}
    </div>
  );
}

export function Table({ children, className }: { children: ReactNode; className?: string }) {
  return (
    // relative: a visually hidden header label (sr-only is position: absolute) stays inside this scroll box instead of
    // widening the whole page on narrow screens.
    <div className={cn("relative overflow-x-auto", className)}>
      <table className="w-full border-collapse text-[13px]">{children}</table>
    </div>
  );
}
export const th = "border-b border-line px-3 py-2 text-left text-xs font-medium text-muted whitespace-nowrap";
export const td = "border-b border-line px-3 py-2 align-top";
/** Add to a th/td that a phone can do without. */
export const wideOnly = "hidden md:table-cell";

export function Notice({ tone = "neutral", children, title }: { tone?: Tone; children: ReactNode; title?: string }) {
  return (
    <div className={cn("rounded-md border px-3 py-2 text-xs", tones[tone])}>
      {title && <div className="mb-0.5 font-semibold">{title}</div>}
      <div className="text-fg/80">{children}</div>
    </div>
  );
}

export function Tabs({ tabs, active, base }: { tabs: { key: string; label: string; count?: number }[]; active: string; base: string }) {
  return (
    <div className="mb-5 flex gap-1 overflow-x-auto [scrollbar-width:none] border-b border-line">
      {tabs.map((t) => (
        <Link key={t.key} href={`${base}${base.includes("?") ? "&" : "?"}tab=${t.key}`} aria-current={t.key === active ? "page" : undefined} className={cn("-mb-px flex h-11 items-center whitespace-nowrap border-b-2 px-3 text-[13px] md:h-9", t.key === active ? "border-accent font-medium text-fg" : "border-transparent text-muted hover:text-fg")}>
          {t.label}
          {t.count !== undefined && <span className="ml-1.5 text-xs text-muted tabular-nums">{t.count}</span>}
        </Link>
      ))}
    </div>
  );
}

/** A section of the app that is more than one page: the tabs that hold its pages together. */
const SECTIONS = {
  inbox: [["/inbox", "Conversations"], ["/approvals", "Emails to approve"]],
  library: [["/contacts", "People"], ["/files", "Files"], ["/profile", "Memory"]],
  settings: [["/settings", "General"], ["/integrations", "Connections"], ["/activity", "History"]],
} as const;
export function SectionTabs({ section, active, counts = {} }: { section: keyof typeof SECTIONS; active: string; counts?: Record<string, number> }) {
  return (
    <div className="mb-5 flex gap-1 overflow-x-auto border-b border-line [scrollbar-width:none]">
      {SECTIONS[section].map(([href, name]) => (
        <Link key={href} href={href} aria-current={href === active ? "page" : undefined} className={cn("-mb-px flex h-11 items-center whitespace-nowrap border-b-2 px-3 text-[13px] md:h-9", href === active ? "border-accent font-medium text-fg" : "border-transparent text-muted hover:text-fg")}>
          {name}{counts[href] ? <span className="ml-1.5 tabular-nums text-accent">{counts[href]}</span> : null}
        </Link>
      ))}
    </div>
  );
}
