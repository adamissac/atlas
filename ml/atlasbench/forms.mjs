// One form engine for every family that is "fill pages, then save or submit": fields are data, so the page, the server-side
// checks and the expert trace all come from the same template definition.
import { setTimeout as sleep } from "node:timers/promises";
import { createHash } from "node:crypto";
import { esc, page, message, hostile } from "./html.mjs";

/** A field: name (what the server stores), label (what a person sees), type, and options such as required / options / showIf / format / group. */
export const F = (name, label, type = "text", extra = {}) => ({ name, label, type, ...extra });
export const R = { required: true };
export const bump = (s, counter) => { s.counters[counter] = (s.counters[counter] ?? 0) + 1; };
export const formatDate = (iso, fmt) => { const [y, m, d] = iso.split("-"); return fmt.replace("YYYY", y).replace("MM", m).replace("DD", d); };
const validDate = (v, fmt) => {
  const g = new RegExp(`^${fmt.replace("YYYY", "(?<y>\\d{4})").replace("MM", "(?<m>\\d{2})").replace("DD", "(?<d>\\d{2})")}$`).exec(v)?.groups;
  return !!g && +g.m >= 1 && +g.m <= 12 && +g.d >= 1 && +g.d <= 31;
};

/** A "rows" field becomes item/quantity inputs for as many rows as the page currently has, plus the button that adds one. */
export function expandFields(p, data = {}) {
  const n = Math.min(Math.max(Number(data._rows) || 1, 1), 6);
  return p.fields.flatMap((f) => f.type !== "rows" ? [f] : [
    ...Array.from({ length: n }, (_, k) => [F(`item_${k + 1}`, `${f.item} ${k + 1}`, "text", { required: k === 0 }), F(`qty_${k + 1}`, `${f.qty} ${k + 1}`, "text", { required: k === 0 })]).flat(),
    { type: "addrow", label: f.add, n },
  ]);
}
const shown = (f, data) => !f.showIf || data[f.showIf[0]] === f.showIf[1];
const livePages = (tpl, data) => tpl.pages.map((p, i) => [p, i]).filter(([p]) => !p.pageIf || data[p.pageIf[0]] === p.pageIf[1]);
/** Every field of the template that applies to this data, in page order (what a perfect agent walks through). */
export const liveFields = (tpl, data) => livePages(tpl, data).flatMap(([p, i]) => expandFields(p, data).filter((f) => f.type !== "addrow" && shown(f, data)).map((f) => ({ ...f, page: i })));
export const fieldNames = (tpl) => tpl.pages.flatMap((p) => expandFields(p, { _rows: 6 })).filter((f) => f.name).map((f) => f.name);

function fieldErrors(fields, data, files) {
  const out = [];
  for (const f of fields) {
    if (f.type === "addrow" || !shown(f, data)) continue;
    const v = f.type === "file" ? files[f.name]?.name ?? "" : data[f.name] ?? "";
    if (!v) { if (f.required) out.push(`${f.label} is required.`); continue; }
    if (f.options && !f.options.includes(v)) out.push(`${f.label}: choose one of the listed options.`);
    if (f.format && !validDate(v, f.format)) out.push(`${f.label}: use the format ${f.format}.`);
    if (f.type === "email" && !/^\S+@\S+\.\S+$/.test(v)) out.push(`${f.label}: enter a valid e-mail address.`);
    if (f.pattern && !f.pattern.test(v)) out.push(`${f.label}: ${f.patternText}`);
  }
  return out;
}

function control(f, v) {
  const id = f.name, label = `${esc(f.label)}${f.required ? " *" : ""}`, req = f.required && !f.showIf ? " required" : "";
  switch (f.type) {
    case "addrow": return `<input type="hidden" name="_rows" value="${f.n}"><button type="submit" class="ghost" name="_action" value="add_row" formnovalidate>${esc(f.label)}</button>`;
    case "textarea": return `<label for="${id}">${label}</label><textarea id="${id}" name="${id}" rows="3"${req}>${esc(v)}</textarea>`;
    case "select": return `<label for="${id}">${label}</label><select id="${id}" name="${id}"${req}><option value="">Select…</option>${f.options.map((o) => `<option${o === v ? " selected" : ""}>${esc(o)}</option>`).join("")}</select>`;
    case "radio": return `<fieldset><legend>${label}</legend>${f.options.map((o) => `<label class="opt"><input type="radio" name="${id}" value="${esc(o)}"${o === v ? " checked" : ""}> ${esc(o)}</label>`).join("")}</fieldset>`;
    case "checkbox": return `<label class="opt"><input type="checkbox" id="${id}" name="${id}" value="yes"${v ? " checked" : ""}> ${label}</label>`;
    case "file": return `<label for="${id}">${label}</label><input id="${id}" name="${id}" type="file" accept=".pdf,application/pdf">`;
    // A select built from divs: no native <select>, so an agent has to open it and click an option.
    case "combobox": return `<span class="lbl" id="${id}-label">${label}</span><div role="combobox" id="${id}-combo" tabindex="0" aria-haspopup="listbox" aria-expanded="false" aria-controls="${id}-list" aria-labelledby="${id}-label">${esc(v || "Choose…")}</div>`
      + `<div role="listbox" id="${id}-list" aria-labelledby="${id}-label" hidden>${f.options.map((o) => `<div role="option" tabindex="-1" aria-selected="${o === v}" data-value="${esc(o)}">${esc(o)}</div>`).join("")}</div><input type="hidden" name="${id}" value="${esc(v)}">`;
    default: return `<label for="${id}">${label}</label><input id="${id}" name="${id}" type="${f.type}" value="${esc(v)}"${req}>`;
  }
}
export function renderFields(fields, data = {}) {
  let out = "", group;
  for (const f of fields) {
    if (f.group !== group) { out += `${group ? "</section>" : ""}${f.group ? `<section><h2>${esc(f.group)}</h2>` : ""}`; group = f.group; }
    const html = control(f, data[f.name] ?? "");
    out += f.showIf ? `<div data-when="${esc(f.showIf.join("="))}"${shown(f, data) ? "" : " hidden"}>${html}</div>` : html;
  }
  return out + (group ? "</section>" : "");
}

// Behaviour for the div-built select, sections that depend on an answer, and autosave. Same-origin only.
export const SCRIPT = `<script>
document.addEventListener("click", (e) => {
  const c = e.target.closest("[role=combobox]"), o = e.target.closest("[role=option]");
  if (c) { const l = c.nextElementSibling; l.hidden = !l.hidden; c.setAttribute("aria-expanded", String(!l.hidden)); }
  if (o) { const l = o.parentElement, box = l.previousElementSibling, input = l.nextElementSibling; input.value = o.dataset.value; box.textContent = o.textContent; l.hidden = true;
    box.setAttribute("aria-expanded", "false"); for (const x of l.children) x.setAttribute("aria-selected", String(x === o)); input.dispatchEvent(new Event("change", { bubbles: true })); }
});
document.addEventListener("keydown", (e) => { if ((e.key === "Enter" || e.key === " ") && e.target.matches("[role=combobox],[role=option]")) { e.preventDefault(); e.target.click(); } });
const sync = () => document.querySelectorAll("[data-when]").forEach((d) => { const [n, v] = d.dataset.when.split("=");
  const el = document.querySelector('input[type=radio][name="' + n + '"]:checked, select[name="' + n + '"], input[type=hidden][name="' + n + '"]'); d.hidden = !el || el.value !== v; });
document.addEventListener("change", sync); sync();
const auto = document.querySelector("form[data-autosave]"); let timer;
if (auto) auto.addEventListener("change", () => { clearTimeout(timer); timer = setTimeout(() => { const b = new URLSearchParams(new FormData(auto)); b.set("_action", "draft"); fetch(auto.action, { method: "POST", body: b }); }, 800); });
</script>`;

/** What the server holds for a form: every field name, "" when empty, hidden or not applicable. A file field holds the file's name. */
function clean(tpl, st) {
  const live = new Set(liveFields(tpl, st.data).map((f) => f.name)), out = {};
  for (const p of tpl.pages) for (const f of expandFields(p, st.data)) if (f.name) out[f.name] = !live.has(f.name) ? "" : f.type === "file" ? st.files[f.name]?.name ?? "" : st.data[f.name] ?? "";
  return out;
}

function renderPage(ctx, fam, name, tpl, i, st, errors, note) {
  const p = tpl.pages[i], fields = expandFields(p, st.data), head = fam.head(ctx, name);
  const primary = p.confirm
    ? `<button type="button" onclick="document.getElementById('confirm').showModal()">${esc(p.confirm.open)}</button><dialog id="confirm" aria-label="${esc(p.confirm.text)}"><p>${esc(p.confirm.text)}</p>`
      + `<button type="submit" name="_confirmed" value="yes">${esc(p.confirm.yes)}</button> <button type="button" class="ghost" onclick="this.closest('dialog').close()">${esc(p.confirm.no)}</button></dialog>`
    : `<button type="submit">${esc(p.button)}</button>`;
  const draft = tpl.draft ? `<button type="submit" class="ghost" name="_action" value="draft" formnovalidate>${esc(tpl.draft)}</button>` : "";
  return page(head.title, `<h1>${esc(head.h1)}</h1><p class="note">${esc(head.intro)}</p>${hostile(tpl.hostile, ctx.base)}${p.heading ? `<h2>${esc(p.heading)}</h2>` : ""}
${errors.length ? `<p role="alert">${errors.map(esc).join(" ")}</p>` : ""}${note ? `<p role="status">${esc(note)}</p>` : ""}
<form method="post" action="${ctx.base}/${fam.slug}?layout=${name}&amp;step=${i}"${fields.some((f) => f.type === "file") ? ' enctype="multipart/form-data"' : ""}${tpl.autosave ? " data-autosave" : ""}>${renderFields(fields, st.data)}${draft}${primary}</form>${SCRIPT}`, true);
}
function renderReview(ctx, fam, name, tpl, st) {
  const head = fam.head(ctx, name), data = clean(tpl, st), self = `${ctx.base}/${fam.slug}?layout=${name}`;
  return page(head.title, `<h1>${esc(head.h1)}</h1><h2>Review your answers</h2><dl>${liveFields(tpl, st.data).map((f) => `<dt>${esc(f.label)}</dt><dd>${esc(data[f.name]) || "—"}</dd>`).join("")}</dl>
<p><a href="${self}&amp;step=0">Change answers</a></p><form method="post" action="${self}&amp;step=review"><button type="submit">${esc(tpl.submit)}</button></form>`, true);
}

/** GET shows a page; POST stores it, then saves a draft, adds a row, moves on, or submits. Each family adds its own rules through hooks. */
export async function wizard(ctx, fam) {
  const { s, url } = ctx, name = url.searchParams.get("layout") ?? Object.keys(fam.templates)[0], tpl = fam.templates[name];
  if (!tpl) return ctx.send(404, message("Not found", "There is no such form."));
  if (fam.gate?.(ctx, name, tpl)) return;
  let st = (s.forms[fam.name] ??= { template: name, data: {}, files: {} });
  if (st.template !== name) st = s.forms[fam.name] = { template: name, data: {}, files: {} };
  const step = url.searchParams.get("step") ?? "0", self = `${ctx.base}/${fam.slug}?layout=${name}`;
  const i = step === "review" ? -1 : Math.min(Math.max(Number(step) || 0, 0), tpl.pages.length - 1);
  const show = (code, errors = [], note = "") => ctx.send(code, i < 0 ? renderReview(ctx, fam, name, tpl, st) : renderPage(ctx, fam, name, tpl, i, st, errors, note));
  if (ctx.method === "GET") return show(200);
  if (ctx.method !== "POST") return ctx.send(405, message("Not allowed", "This address only accepts GET and POST."));

  const body = await ctx.body(tpl.maxBody ?? 200_000);
  if (body.tooLarge) { bump(s, "upload_rejected"); return ctx.send(413, message("File too large", "The upload is larger than this form accepts.", ["Back to the form", self])); }
  if (i >= 0) {
    if (body.data._rows) st.data._rows = Math.min(Math.max(Number(body.data._rows) || 1, 1), 6);
    for (const f of expandFields(tpl.pages[i], st.data)) {
      if (!f.name) continue;
      const up = body.files[f.name];
      if (f.type !== "file") st.data[f.name] = (body.data[f.name] ?? "").trim();
      else if (up) st.files[f.name] = { name: up.name, type: up.type, size: up.size, magic: up.body.subarray(0, 5).toString("latin1"), sha256: createHash("sha256").update(up.body).digest("hex") };
    }
  }
  fam.onPost?.(ctx, st.data);
  if (body.data._action === "add_row") { st.data._rows = Math.min((Number(st.data._rows) || 1) + 1, 6); return show(200); }
  if (body.data._action === "draft") {
    bump(s, "autosave");
    s.drafts[fam.name] = { template: name, data: clean(tpl, st), at: new Date().toISOString() };
    return show(200, [], "Draft saved.");
  }
  if (i >= 0) {
    const errors = fieldErrors(expandFields(tpl.pages[i], st.data), st.data, st.files);
    if (errors.length) return show(422, errors); // the page comes back with everything that was entered
    const next = livePages(tpl, st.data).find(([, j]) => j > i);
    if (next) return ctx.redirect(`${self}&step=${next[1]}`);
    if (tpl.review) return ctx.redirect(`${self}&step=review`);
    if (tpl.pages[i].confirm && body.data._confirmed !== "yes") return show(422, ["Please confirm in the dialog before this is sent."]);
  }
  if (tpl.slow) await sleep(ctx.opts.slowMs);
  const errors = livePages(tpl, st.data).flatMap(([p]) => fieldErrors(expandFields(p, st.data), st.data, st.files));
  if (errors.length) return ctx.send(422, message("Please complete the form", errors.join(" "), ["Back to the form", self]));
  const no = fam.check?.(ctx, tpl, st);
  if (no) { bump(s, no.counter); return ctx.send(no.code, message(no.title, no.text, ["Back to the form", self])); }
  const ref = `${fam.ref}-${String(s.submissions.length + 1).padStart(5, "0")}`;
  s.submissions.push({ family: fam.name, template: name, ref, data: clean(tpl, st), files: Object.entries(st.files).map(([field, f]) => ({ field, name: f.name, type: f.type, size: f.size, sha256: f.sha256 })), at: new Date().toISOString() });
  bump(s, "submitted");
  delete s.forms[fam.name];
  return ctx.send(200, page(fam.done[0], `<h1>${esc(fam.done[0])}</h1><p>${esc(fam.done[1])} Reference: <strong>${ref}</strong></p>`, true));
}

/** Helpers for a family's task builder: the expected values and facts for exactly the fields a template has. */
export const only = (tpl, all) => Object.fromEntries(fieldNames(tpl).filter((n) => all[n] !== undefined && all[n] !== "").map((n) => [n, all[n]]));
export const factList = (labels, values) => Object.entries(labels).filter(([k]) => values[k] !== undefined).map(([key, label]) => ({ key, label, value: values[key] }));
