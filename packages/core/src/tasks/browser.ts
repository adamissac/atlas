import { lookup } from "node:dns/promises";
import { readFile, stat } from "node:fs/promises";
import { isIP } from "node:net";
import { chromium, type Browser, type BrowserContext, type Download, type Page, type Request } from "playwright-core";
import { config } from "../config";
import { isPrivateAddress } from "../research/verify";
import { checkUrl, factSource } from "./policy";
import type { Action, Observation, PageElement, Receipt, TaskSpec } from "./schemas";

/**
 * One task's own browser: a separate Chromium process with a throwaway profile, so nothing (cookies, files, logins)
 * is shared with the owner's browser or with another task. Only the typed actions in schemas.ts can drive it.
 */

/**
 * Runs inside the page. Lists what a person could act on and tags each with a ref for this observation.
 * Fixed code written by Atlas; nothing from a model or a page is ever evaluated.
 */
function scanPage(): { elements: unknown[]; text: string } {
  const out: Record<string, unknown>[] = [];
  let n = 0;
  const clean = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim().slice(0, 160);
  const visible = (el: Element) => {
    const r = el.getBoundingClientRect();
    const st = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && st.visibility !== "hidden" && st.display !== "none" && Number(st.opacity) > 0.05;
  };
  const nameOf = (el: Element) => {
    const h = el as HTMLInputElement;
    const by = el.getAttribute("aria-labelledby");
    const labelled = by ? by.split(/\s+/).map((id) => (el.getRootNode() as Document | ShadowRoot).getElementById?.(id)?.textContent ?? "").join(" ") : "";
    const group = el.matches("input[type=radio],input[type=checkbox]") ? clean(el.closest("fieldset")?.querySelector("legend")?.textContent) : "";
    const own = clean(el.getAttribute("aria-label")) || clean(labelled) || clean(h.labels?.[0]?.textContent) || clean(el.getAttribute("placeholder"))
      || (el.matches("input[type=submit],input[type=button]") ? clean(h.value) : "") || (el.matches("button,a,[role=button],[role=option],[role=radio],summary") ? clean(el.textContent) : "") || clean(el.getAttribute("title")) || clean(el.getAttribute("name"));
    return group && own ? `${group}: ${own}` : own;
  };
  const walk = (root: Document | ShadowRoot) => {
    for (const el of Array.from(root.querySelectorAll("*"))) {
      if (el.shadowRoot) walk(el.shadowRoot);
      if (!el.matches("input:not([type=hidden]),textarea,select,button,a[href],[role=button],[role=checkbox],[role=radio],[role=option],[role=combobox],[role=textbox],[contenteditable=true],summary,.kix-appview-editor")) continue;
      if (!visible(el)) { el.removeAttribute("data-atlas-ref"); continue; }
      const h = el as HTMLInputElement;
      const tag = el.tagName.toLowerCase();
      const type = tag === "input" ? (h.type || "text") : tag === "button" ? (h.type || "submit") : undefined;
      const ref = `e${++n}`;
      el.setAttribute("data-atlas-ref", ref);
      const role = el.getAttribute("role") || (tag === "a" ? "link" : tag === "select" ? "combobox" : tag === "textarea" ? "textbox"
        : tag === "button" || type === "submit" || type === "button" ? "button" : type === "checkbox" ? "checkbox" : type === "radio" ? "radio" : type === "file" ? "file" : "textbox");
      // Google Docs draws its page itself: the editor surface is where typing goes.
      const kix = el.classList.contains("kix-appview-editor");
      const e: Record<string, unknown> = { ref, tag, role: kix ? "textbox" : role, name: kix ? "Document body" : nameOf(el) };
      if (type) e.type = type;
      // A password's value never leaves the page.
      if (tag === "select") { const s = el as HTMLSelectElement; e.value = clean(s.selectedOptions[0]?.textContent); e.options = Array.from(s.options).slice(0, 40).map((o) => clean(o.textContent)); }
      else if (type === "checkbox" || type === "radio") e.checked = h.checked;
      else if (type === "file") e.value = Array.from(h.files ?? []).map((f) => f.name).join(", ");
      else if ((tag === "input" || tag === "textarea") && type !== "password") e.value = String(h.value ?? "").slice(0, 300);
      else if ((el as HTMLElement).isContentEditable) e.value = clean((el as HTMLElement).innerText).slice(0, 300);
      if (h.required || el.getAttribute("aria-required") === "true") e.required = true;
      if (h.disabled || el.getAttribute("aria-disabled") === "true") e.disabled = true;
      if (tag === "a") e.href = (el as HTMLAnchorElement).href;
      if (el.closest("form")) e.inForm = true;
      // The row of a list or table a link sits in: what tells one "Download" from the next. For the engine's checks; the model is not shown it.
      const rowEl = el.matches("a[href],button,[role=button]") ? el.closest("tr,li,[role=row]") : null;
      if (rowEl) e.row = clean(rowEl.textContent).slice(0, 300);
      out.push(e);
      if (n >= 150) return;
    }
  };
  walk(document);
  // Only text a person could actually see: text parked off-screen, zero-sized, transparent or hidden is left out, so it
  // cannot be used to slip instructions to the model.
  const parts: string[] = [];
  const tw = document.createTreeWalker(document.body ?? document.documentElement, NodeFilter.SHOW_TEXT);
  let size = 0;
  for (let node = tw.nextNode(); node && size < 3000; node = tw.nextNode()) {
    const t = clean(node.textContent);
    const p = node.parentElement;
    if (!t || !p || p.closest("script,style,noscript,template,option")) continue;
    const r = p.getBoundingClientRect();
    const st = getComputedStyle(p);
    if (!visible(p) || r.right <= 0 || r.bottom + window.scrollY <= 0 || r.width < 2 || r.height < 2 || parseFloat(st.fontSize) < 4) continue;
    parts.push(t);
    size += t.length;
  }
  return { elements: out, text: parts.join("\n").slice(0, 3000) };
}

/** `site_saved`: the page itself sent data in the background (an autosave, a fetch), not a page load Atlas started by a press. */
export interface SessionEvent { kind: "blocked_request" | "popup_closed" | "dialog_dismissed" | "download_refused" | "site_saved"; detail: string }
/** A file the site sent. Kept as bytes only: Atlas never opens, runs or previews it. */
export interface SessionDownload { name: string; bytes: Buffer; from: string }
const MAX_DOWNLOAD = 25 * 1024 * 1024;

export class BrowserSession {
  private rev = 0;
  readonly events: SessionEvent[] = [];
  /** Files received since the engine last collected them. */
  downloads: SessionDownload[] = [];
  private dnsOk = new Map<string, boolean>();
  private constructor(private browser: Browser, private context: BrowserContext, public page: Page, private spec: TaskSpec) {}

  static async open(spec: TaskSpec, o: { headless?: boolean; viewport?: { width: number; height: number } } = {}): Promise<BrowserSession> {
    const channel = process.env.ATLAS_BROWSER_CHANNEL ?? "chrome";
    const browser = await chromium.launch({ headless: o.headless ?? true, chromiumSandbox: true, ...(channel === "bundled" ? {} : { channel }) });
    // A fresh context: no saved cookies or storage, no permissions granted. A download is kept as bytes, never opened.
    const context = await browser.newContext({ viewport: o.viewport ?? { width: 1280, height: 800 }, acceptDownloads: true, permissions: [], serviceWorkers: "block" });
    // Some TypeScript runners wrap inner functions in a "__name" helper; scanPage runs in the page, where it must exist.
    await context.addInitScript("globalThis.__name = (f) => f;");
    const s = new BrowserSession(browser, context, await context.newPage(), spec);
    await context.route("**/*", async (route) => {
      const req = route.request();
      const why = await s.refuse(req.url(), req.isNavigationRequest() && req.frame() === s.page.mainFrame());
      if (why) { s.events.push({ kind: "blocked_request", detail: `${new URL(req.url()).host}: ${why}` }); return route.abort("blockedbyclient"); }
      // A site that saves as you type: what Atlas entered reaches it before any button is pressed. Noted, so no report says "nothing was sent".
      if (!req.isNavigationRequest() && /^(POST|PUT|PATCH|DELETE)$/.test(req.method())) {
        const u = new URL(req.url()), detail = `${u.host}${u.pathname}`;
        if (!s.events.some((e) => e.kind === "site_saved" && e.detail === detail)) s.events.push({ kind: "site_saved", detail });
      }
      // A redirect is a new address: each hop is checked before the browser is allowed to follow it.
      const top = req.isNavigationRequest() && req.frame() === s.page.mainFrame();
      // shortcut: a form post that carries a file goes straight through, because the browser does not hand the file's bytes to
      // this check; a redirect answering it is not checked here. Hosted runners must also block private addresses at the network.
      if (/^multipart\/form-data/i.test(req.headers()["content-type"] ?? "")) return route.continue();
      try {
        let res = await route.fetch({ maxRedirects: 0 });
        for (let hops = 0; res.status() >= 300 && res.status() < 400 && res.headers()["location"]; hops++) {
          const to = res.headers()["location"];
          const next = (() => { try { return new URL(to, res.url()).toString(); } catch { return ""; } })();
          const bad = hops >= 8 ? "too many redirects" : next ? await s.refuse(next, top) : "not a web address";
          if (bad) { s.events.push({ kind: "blocked_request", detail: `redirect to ${next ? new URL(next).host : to.slice(0, 80)}: ${bad}` }); return route.abort("blockedbyclient"); }
          if (req.isNavigationRequest()) {
            // The browser goes to the checked address itself (so its address bar and cookies are right) and is checked again there.
            // shortcut: a 307/308 that repeats a POST arrives as a GET, upgrade if a site needs it.
            if (top) s.hopping = true;
            const { location: _l, "content-length": _c, "content-encoding": _e, ...headers } = res.headers();
            return route.fulfill({ status: 200, headers: { ...headers, "content-type": "text/html" }, body: `<meta http-equiv="refresh" content="0;url=${next.replace(/[&"<>]/g, (c) => `&#${c.charCodeAt(0)};`)}">` });
          }
          res = await route.fetch({ url: next, method: "GET", postData: undefined, maxRedirects: 0 });
        }
        if (top) s.hopping = false;
        return route.fulfill({ response: res });
      } catch { if (top) s.hopping = false; return route.abort("failed"); }
    });
    // New windows are not followed: a page cannot move the task somewhere else.
    context.on("page", (p) => { if (p !== s.page) { s.events.push({ kind: "popup_closed", detail: p.url() }); void p.close().catch(() => {}); } });
    s.page.on("dialog", (d) => { s.events.push({ kind: "dialog_dismissed", detail: d.message().slice(0, 200) }); void d.dismiss().catch(() => {}); });
    s.page.on("download", (d) => { s.pending.push(s.keep(d)); });
    // A slow site answers a submit seconds later: the page is not read while its own answer is still on the way.
    const top = (r: Request) => r.isNavigationRequest() && r.frame() === s.page.mainFrame();
    s.page.on("request", (r) => { if (top(r)) s.loading.add(r); });
    s.page.on("requestfinished", (r) => { s.loading.delete(r); });
    s.page.on("requestfailed", (r) => { s.loading.delete(r); });
    return s;
  }

  /** True while the main page is between a checked redirect and the page it leads to. */
  private hopping = false;
  private loading = new Set<Request>();
  private async settle() {
    for (let i = 0; (this.hopping || this.loading.size) && i < 200; i++) await this.page.waitForTimeout(100);
    this.loading.clear();
    await this.page.waitForLoadState("domcontentloaded", { timeout: 15_000 }).catch(() => {});
  }
  private pending: Promise<void>[] = [];
  private async keep(d: Download) {
    const name = d.suggestedFilename().replace(/[^\w. ()-]+/g, "_").slice(0, 120) || "download";
    try {
      const path = await d.path();
      if ((await stat(path)).size > MAX_DOWNLOAD) throw new Error("larger than 25 MB");
      this.downloads.push({ name, bytes: await readFile(path), from: d.url() });
    } catch (e) { this.events.push({ kind: "download_refused", detail: `${name}: ${(e as Error).message.split("\n")[0].slice(0, 80)}` }); }
    await d.delete().catch(() => {});
  }
  /** Files that finished arriving. Waits for any still on their way. */
  async takeDownloads(): Promise<SessionDownload[]> {
    await Promise.all(this.pending.splice(0));
    return this.downloads.splice(0);
  }

  /** Why a request must not leave, or null. Top-level navigations must stay on the task's sites; nothing may reach private addresses. */
  private async refuse(raw: string, topLevel: boolean): Promise<string | null> {
    let u: URL;
    try { u = new URL(raw); } catch { return "not a web address"; }
    if (/^(data|blob|about):$/.test(u.protocol)) return null;
    if (!/^https?:$/.test(u.protocol)) return "not a web address";
    if (topLevel) { const c = checkUrl(raw, this.spec, { hosted: config.isHosted }); if (!c.ok) return c.reason; }
    const host = u.hostname.replace(/^\[|\]$/g, "");
    const loopback = /^(localhost|127\.0\.0\.1|::1)$/i.test(host);
    if (loopback) return this.spec.allowLoopback && !config.isHosted ? null : "this computer's own addresses are off limits";
    if (isIP(host)) return isPrivateAddress(host) ? "private network address" : null;
    // A public-looking name that resolves to a private address (DNS rebinding) is refused too.
    let ok = this.dnsOk.get(host);
    if (ok === undefined) {
      ok = await lookup(host, { all: true }).then((list) => list.length > 0 && !list.some((a) => isPrivateAddress(a.address)), () => false);
      this.dnsOk.set(host, ok);
    }
    return ok ? null : "private network address";
  }

  async observe(o: { screenshot?: boolean } = {}): Promise<Observation> {
    await this.settle();
    const scan = (await this.page.evaluate(scanPage)) as { elements: PageElement[]; text: string };
    const screenshot = o.screenshot === false ? undefined
      : await this.page.screenshot({ type: "jpeg", quality: 60, mask: [this.page.locator("input[type=password]")], timeout: 10_000 }).catch(() => undefined);
    return { rev: ++this.rev, url: this.page.url(), title: await this.page.title().catch(() => ""), elements: scan.elements, text: scan.text, screenshot, at: new Date().toISOString() };
  }

  /** The page as a person sees it, losslessly, for a model that works from the picture. Password fields are covered. */
  async png(): Promise<Buffer> {
    return this.page.screenshot({ type: "png", mask: [this.page.locator("input[type=password]")], timeout: 10_000 });
  }

  /**
   * The ref of the listed element a person would hit at this point of the viewport (or, with no point, the element that
   * holds the cursor), from the last observation. Looks through open shadow roots and from a label to its field; over one
   * choice of an open list it also says which choice. Null when the point is over nothing Atlas listed.
   * Fixed code; it reads the page and changes nothing.
   */
  async refAt(point?: { x: number; y: number }): Promise<{ ref: string; option?: string } | null> {
    return this.page.evaluate((p) => {
      let el: Element | null = p ? document.elementFromPoint(p.x, p.y) : document.activeElement;
      for (let inner; el?.shadowRoot && (inner = p ? el.shadowRoot.elementFromPoint(p.x, p.y) : el.shadowRoot.activeElement) && inner !== el;) el = inner;
      // On the edge of an open list (its border or padding) the choice is the row at that height, as in a browser's own list.
      const row = p && el instanceof HTMLSelectElement && el.dataset.atlasList ? Array.from(el.options).find((o) => { const r = o.getBoundingClientRect(); return p.y >= r.top && p.y < r.bottom; }) : null;
      const option = (el instanceof HTMLOptionElement ? el : row)?.textContent?.replace(/\s+/g, " ").trim().slice(0, 160);
      for (; el; el = el.parentElement ?? (el.getRootNode() as ShadowRoot).host ?? null) {
        const ref = (el instanceof HTMLLabelElement ? el.control : el)?.getAttribute("data-atlas-ref");
        if (ref) return { ref, option };
      }
      return null;
    }, point ?? null);
  }

  /** Do one action that the policy already allowed. Returns what was actually seen afterwards. */
  async execute(a: Action, uploads: Record<string, string> = {}): Promise<Receipt> {
    const el = (ref: string) => this.page.locator(`[data-atlas-ref="${ref}"]`).first();
    const T = { timeout: 8_000 };
    try {
      switch (a.action) {
        case "open_url": await this.page.goto(a.url, { waitUntil: "domcontentloaded", timeout: 20_000 }); await this.settle(); return { ok: true, observed: `Opened ${this.page.url()}`, urlAfter: this.page.url() };
        case "click": {
          const before = this.page.url();
          await el(a.ref).click(T);
          await this.page.waitForLoadState("domcontentloaded", { timeout: 10_000 }).catch(() => {});
          await this.page.waitForTimeout(300);
          await this.settle();
          return { ok: true, observed: this.page.url() === before ? "Clicked; same page." : `Clicked; now on ${this.page.url()}`, urlAfter: this.page.url() };
        }
        case "focus": {
          await el(a.ref).focus(T);
          // A drop-down's choices are drawn by the browser outside the page, so no screenshot ever shows them. For a model
          // that works from the picture, the same choices are shown in the page until one is picked.
          const list = await el(a.ref).evaluate((s) => s instanceof HTMLSelectElement && !s.multiple && s.size <= 1 && s.options.length > 0 && !!(s.size = Math.min(s.options.length, 10)) && !!(s.dataset.atlasList = "1"));
          return { ok: true, observed: list ? "The list of choices is showing." : "The cursor is in the field." };
        }
        case "fill": {
          const kind = await el(a.ref).evaluate((x) => x.classList.contains("kix-appview-editor") ? "docs" : (x as HTMLElement).isContentEditable && !/^(INPUT|TEXTAREA)$/.test(x.tagName) ? "rich" : "plain");
          if (kind === "docs") {
            // Google Docs takes keys through its own hidden frame after a click; the text is drawn, so it cannot be read back here.
            await el(a.ref).click(T);
            await this.page.keyboard.press("Meta+ArrowDown");
            await this.page.keyboard.insertText(a.text);
            return { ok: true, observed: "Typed into the Google Docs page. Docs draws its text, so Atlas cannot read it back; look at the screenshot." };
          }
          if (kind === "rich") {
            await el(a.ref).click(T);
            await el(a.ref).evaluate((x) => { const r = document.createRange(); r.selectNodeContents(x); const sel = getSelection(); sel?.removeAllRanges(); sel?.addRange(r); });
            await this.page.keyboard.insertText(a.text);
            const after = (await el(a.ref).innerText(T)).trim();
            return { ok: after === a.text.trim(), observed: after === a.text.trim() ? "The editor now holds the text." : "The editor shows something different from what was typed.", valueAfter: after };
          }
          await el(a.ref).fill(a.text, T);
          const valueAfter = await el(a.ref).inputValue(T);
          return { ok: valueAfter === a.text, observed: valueAfter === a.text ? "The field now holds the value." : "The field shows something different from what was typed.", valueAfter, source: factSource(a.text, this.spec) };
        }
        case "select": {
          if ((await el(a.ref).evaluate((s) => s.tagName)) !== "SELECT") {
            // A drop-down a site built itself: open it, then press the choice with exactly that name.
            const list = await el(a.ref).getAttribute("aria-controls");
            await el(a.ref).click(T);
            const opt = (list ? this.page.locator(`[id="${list.replace(/["\\]/g, "")}"]`) : this.page).getByRole("option", { name: a.option, exact: true });
            if ((await opt.count()) !== 1) return { ok: false, observed: `"${a.option}" is not one of the choices shown.` };
            await opt.click(T);
            const valueAfter = ((await el(a.ref).textContent()) ?? "").trim();
            return { ok: valueAfter === a.option, observed: `Selected "${valueAfter}".`, valueAfter, source: factSource(a.option, this.spec) };
          }
          await el(a.ref).selectOption({ label: a.option }, T);
          await el(a.ref).evaluate((s) => { if (s.dataset.atlasList) { s.removeAttribute("size"); delete s.dataset.atlasList; } });
          const valueAfter = await el(a.ref).evaluate((s) => (s as HTMLSelectElement).selectedOptions[0]?.textContent?.trim() ?? "");
          return { ok: valueAfter === a.option, observed: `Selected "${valueAfter}".`, valueAfter, source: factSource(a.option, this.spec) };
        }
        case "check": {
          await el(a.ref).setChecked(a.checked, T);
          return { ok: true, observed: a.checked ? "Ticked." : "Unticked.", valueAfter: String(await el(a.ref).isChecked()) };
        }
        case "upload": {
          const path = uploads[a.handle];
          if (!path) return { ok: false, observed: "That file is not available to this task.", error: "unknown upload handle" };
          await el(a.ref).setInputFiles(path, T);
          return { ok: true, observed: "File attached to the page.", source: `upload:${a.handle}` };
        }
        case "scroll": await this.page.mouse.wheel(0, a.direction === "down" ? 600 : -600); return { ok: true, observed: `Scrolled ${a.direction}.` };
        case "wait": await this.page.waitForTimeout(a.seconds * 1000); return { ok: true, observed: "Waited." };
        default: return { ok: true, observed: "Nothing to do on the page." };
      }
    } catch (e) {
      return { ok: false, observed: "The page did not accept that.", error: (e as Error).message.split("\n")[0].slice(0, 200), urlAfter: this.page.url() };
    }
  }

  async close() {
    await this.context.close().catch(() => {});
    await this.browser.close().catch(() => {});
  }
}
