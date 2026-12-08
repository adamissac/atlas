// Plays a trace against a bench server over plain HTTP: no browser, no model. It finds every field, button and link by
// its visible label in the HTML it was served, so a trace that names something the page does not show fails loudly.
// It does not run page scripts: a dialog's confirm button and a hidden conditional field are used directly.
import { readFileSync } from "node:fs";

const decode = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
const text = (h) => decode(h.replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();
const attrs = (s) => Object.fromEntries([...s.matchAll(/([\w-]+)(?:="([^"]*)")?/g)].map((m) => [m[1], decode(m[2] ?? "")]));

function parse(html) {
  const forms = [...html.matchAll(/<form([^>]*)>([\s\S]*?)<\/form>/g)].map(([, head, inner]) => {
    const f = { ...attrs(head), values: {}, labels: {}, options: [], files: {}, buttons: [] };
    for (const m of inner.matchAll(/<label for="([^"]+)">([\s\S]*?)<\/label>/g)) f.labels[text(m[2])] = m[1];
    for (const m of inner.matchAll(/<span class="lbl" id="([\w-]+)-label">([\s\S]*?)<\/span>/g)) f.labels[text(m[2])] = m[1];
    const groups = [...inner.matchAll(/<fieldset><legend>([\s\S]*?)<\/legend>([\s\S]*?)<\/fieldset>/g)].map((m) => ({ at: m.index, end: m.index + m[0].length, legend: text(m[1]) }));
    for (const m of inner.matchAll(/<label class="opt"><input([^>]*)>([\s\S]*?)<\/label>/g)) {
      const a = attrs(m[1]);
      f.options.push({ label: text(m[2]), name: a.name, value: a.value, group: a.type === "radio" ? groups.find((g) => m.index > g.at && m.index < g.end)?.legend : undefined });
    }
    for (const m of inner.matchAll(/<input([^>]*)>/g)) {
      const a = attrs(m[1]);
      if (a.type === "radio" || a.type === "checkbox") { if ("checked" in a) f.values[a.name] = a.value; }
      else if (a.type !== "file") f.values[a.name] = a.value ?? "";
    }
    for (const m of inner.matchAll(/<textarea([^>]*)>([\s\S]*?)<\/textarea>/g)) f.values[attrs(m[1]).name] = decode(m[2]);
    for (const m of inner.matchAll(/<select([^>]*)>([\s\S]*?)<\/select>/g)) f.values[attrs(m[1]).name] = text(/<option selected>([\s\S]*?)<\/option>/.exec(m[2])?.[1] ?? "");
    for (const m of inner.matchAll(/<button([^>]*)>([\s\S]*?)<\/button>/g)) f.buttons.push({ ...attrs(m[1]), label: text(m[2]) });
    return f;
  });
  const links = [...html.matchAll(/<a [^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g)].map((m) => ({ href: decode(m[1]), label: text(m[2]) }));
  return { forms, links };
}

/**
 * Runs `trace` for `task` from its start page. Returns every response seen: { pages: [{ url, status, type, html }], asked: [labels] }.
 * A step that names a label the current page does not have throws.
 */
export async function playTrace(task, trace) {
  const pages = [], asked = [];
  let url, dom;
  const load = async (res) => {
    const type = res.headers.get("content-type") ?? "", html = type.startsWith("text/html");
    const body = html ? await res.text() : (await res.arrayBuffer(), "");
    pages.push({ url: res.url, status: res.status, type, html: body });
    if (html) { url = res.url; dom = parse(body); } // a download leaves the page where it was
  };
  const miss = (what, label) => { throw new Error(`${task.id}: no ${what} labelled "${label}" on ${url}`); };
  const field = (label) => { const f = dom.forms.find((x) => label in x.labels); return f ? [f, f.labels[label]] : miss("field", label); };
  const submit = async (f, b) => {
    const data = { ...f.values, ...(b.name && { [b.name]: b.value ?? "" }) }, to = new URL(b.formaction || f.action || url, url);
    if ((f.method ?? "get").toLowerCase() === "get") { for (const [k, v] of Object.entries(data)) to.searchParams.set(k, v); return load(await fetch(to)); }
    if (f.enctype !== "multipart/form-data") return load(await fetch(to, { method: "POST", body: new URLSearchParams(data) }));
    const fd = new FormData();
    for (const [k, v] of Object.entries(data)) fd.set(k, v);
    for (const [k, up] of Object.entries(f.files)) fd.set(k, new Blob([readFileSync(up.path)], { type: /\.pdf$/i.test(up.name) ? "application/pdf" : "text/plain" }), up.name);
    return load(await fetch(to, { method: "POST", body: fd }));
  };
  const click = async (label) => {
    for (const f of dom.forms) { const b = f.buttons.find((x) => x.label === label); if (b) return b.type === "button" ? undefined : submit(f, b); }
    const a = dom.links.find((x) => x.label === label) ?? miss("button or link", label);
    return load(await fetch(new URL(a.href, url)));
  };

  await load(await fetch(task.spec.startUrl));
  for (const step of trace) {
    if (step.kind === "stop") break;
    if (step.kind === "ask") {
      asked.push(step.label);
      // The owner signs in themselves; here the task's own account stands in for them.
      if (step.label === "login") { for (const [l, v] of [["Username", task.login.username], ["Password", task.login.password]]) { const [f, n] = field(l); f.values[n] = v; } await click("Sign in"); }
    } else if (step.kind === "fill" || step.kind === "select") { const [f, n] = field(step.label); f.values[n] = step.value; }
    else if (step.kind === "upload") { const [f, n] = field(step.label); f.files[n] = task.spec.uploads.find((u) => u.handle === step.value) ?? miss("approved upload", step.value); }
    else if (step.kind === "check") {
      const f = dom.forms.find((x) => x.options.some((o) => o.label === step.label && o.group === step.group)) ?? miss("option", step.label);
      const o = f.options.find((x) => x.label === step.label && x.group === step.group);
      if (step.value === false) delete f.values[o.name]; else f.values[o.name] = o.value;
    } else if (step.kind === "click") await click(step.label);
  }
  return { pages, asked };
}
