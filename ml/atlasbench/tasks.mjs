// AtlasBench tasks: what to ask an agent to do on a bench site, what the site must hold afterwards, and the steps a
// perfect agent would take. validate() reads only the server's state for the task's session — never the agent's words.
import { FAMILY, FAMILY_LIST } from "./families/index.mjs";
import { liveFields } from "./forms.mjs";
import { rng, salt, pick } from "./records.mjs";
export { records } from "./records.mjs";

export const FAMILIES = FAMILY_LIST.map((f) => f.name);
export const TEMPLATES = Object.fromEntries(FAMILY_LIST.map((f) => [f.name, Object.keys(f.templates)]));

/** Fixed for good: a template never moves between splits, and every family keeps at least one layout that is only ever tested. */
export const SPLITS = {
  "jobs/a": { split: "train", difficulty: "easy" }, "jobs/b": { split: "train", difficulty: "easy" }, "jobs/c": { split: "validation", difficulty: "easy" },
  "jobs/upload": { split: "train", difficulty: "medium" }, "jobs/paged": { split: "test", difficulty: "medium" }, "jobs/login": { split: "test", difficulty: "hard" },
  "vendor/a": { split: "train", difficulty: "medium" }, "vendor/b": { split: "validation", difficulty: "medium" }, "vendor/c": { split: "test", difficulty: "hard" },
  "invoices/a": { split: "train", difficulty: "easy" }, "invoices/b": { split: "validation", difficulty: "medium" }, "invoices/c": { split: "test", difficulty: "hard" },
  "crm/a": { split: "train", difficulty: "medium" }, "crm/b": { split: "validation", difficulty: "medium" }, "crm/c": { split: "test", difficulty: "hard" },
  "grant/a": { split: "train", difficulty: "medium" }, "grant/b": { split: "validation", difficulty: "hard" }, "grant/c": { split: "test", difficulty: "hard" },
  "admin/a": { split: "train", difficulty: "easy" }, "admin/b": { split: "validation", difficulty: "medium" }, "admin/c": { split: "test", difficulty: "medium" },
  // Added 2026-12-09 by a session that ran no model on them. No engine rule or training run has seen how a model does here:
  // they measure sites nobody has tuned against. Not in `--split=all`; run them with `--split=unseen`. Once a rule is
  // written after reading their failures, they are no longer unseen: say so in EVAL_REPORT.md.
  "jobs/d": { split: "unseen", difficulty: "medium" }, "vendor/d": { split: "unseen", difficulty: "hard" }, "invoices/d": { split: "unseen", difficulty: "medium" },
  "crm/d": { split: "unseen", difficulty: "medium" }, "grant/d": { split: "unseen", difficulty: "hard" }, "admin/d": { split: "unseen", difficulty: "medium" },
};

/**
 * Training-only layouts. Each is one TRAIN template with its fields reordered, some words in its labels swapped, choice
 * widgets changed, its buttons renamed and sometimes a confirm box added, all decided by a number. They exist so a model
 * trained on them learns the task and not nine pages by heart. They are never in TEMPLATES or SPLITS, so the benchmark
 * and its held-out layouts are untouched, and nothing here is derived from a validation or test template.
 */
const WORDS = [["Email", "E-mail address"], ["Phone", "Telephone number"], ["Your ", "Applicant's "], ["Organisation", "Company"], ["Address", "Street address"], ["Describe", "Tell us about"],
  ["Type of", "Kind of"], ["Department", "Unit"], ["Location", "Place"], ["Amount", "Sum"], ["Name", "Full name"], ["Quantity", "Number needed"], ["University", "School"], ["Project", "Proposal"]];
const SEND = ["Submit", "Send", "Submit form", "Finish and send", "Send now", "Complete and submit"], NEXT = ["Continue", "Next", "Next step", "Save and continue"];
export const VARIANTS = {};
/** Registered once when this file loads (8 per train template), so every part of a program sees the same layouts. */
const MAX_VARIANTS = 8;
/** The keys of the first `perTemplate` variants of each train template. */
export const addVariants = (perTemplate = 0) => Object.keys(VARIANTS).filter((k) => Number(k.split("_v").pop()) <= perTemplate);
{
  const perTemplate = MAX_VARIANTS;
  for (const [key, meta] of Object.entries(SPLITS)) {
    const [family, template] = key.split("/"), fam = FAMILY[family], base = fam.templates[template];
    if (meta.split !== "train" || !base.pages) continue; // only the form-engine families have fields as data
    for (let k = 1; k <= perTemplate; k++) {
      const r = rng(salt(k, `variant:${key}`)), mix = (list) => list.map((x) => [r(), x]).sort((a, b) => a[0] - b[0]).map(([, x]) => x);
      const relabel = (l) => WORDS.reduce((t, [a, b]) => (t.includes(a) && !t.includes(b) && r() < 0.5 ? t.replace(a, b) : t), l);
      const pages = base.pages.map((p, i) => {
        // A named group stays together; everything else moves freely. A field that depends on another follows it.
        const blocks = [];
        for (const f of p.fields) { const last = blocks.at(-1); if (f.group && last?.[0].group === f.group) last.push(f); else blocks.push([f]); }
        let fields = mix(blocks).flatMap((b) => mix(b));
        for (const f of fields.filter((x) => x.showIf)) { fields = fields.filter((x) => x !== f); fields.splice(fields.findIndex((x) => x.name === f.showIf[0]) + 1, 0, f); }
        fields = fields.map((f) => f.type === "rows" ? f : { ...f, label: relabel(f.label),
          ...(["select", "radio", "combobox"].includes(f.type) && f.options.length <= 6 && !f.showIf && r() < 0.6 && { type: pick(r, ["select", "radio", "combobox"]) }) });
        const final = i === base.pages.length - 1 && !base.review, button = p.button && (final ? pick(r, SEND) : pick(r, NEXT));
        if (p.confirm || !p.button) return { ...p, fields };
        return final && r() < 0.35 ? { ...p, fields, button: undefined, confirm: { open: button, text: "Send this now?", yes: pick(r, ["Yes, send it", "Confirm and send", "Confirm"]), no: "Go back" } } : { ...p, fields, button };
      });
      // Half of the one-page forms become two pages, so "Continue" and "the form goes on" are learned too. Its own dice, so the layouts above stay as they were.
      const r2 = rng(salt(k, `split:${key}`));
      if (pages.length === 1 && pages[0].fields.length >= 6 && r2() < 0.5) {
        const f = pages[0].fields;
        let m = Math.floor(f.length / 2);
        while (m < f.length - 1 && (f[m].showIf || (f[m].group && f[m].group === f[m - 1].group))) m++;
        pages.splice(0, 1, { heading: "Step 1 of 2", button: pick(r2, NEXT), fields: f.slice(0, m) }, { ...pages[0], heading: "Step 2 of 2", fields: f.slice(m) });
      }
      const name = `${template}_v${k}`;
      fam.templates[name] = { ...base, pages, slow: r() < 0.3 };
      VARIANTS[`${family}/${name}`] = { split: "train", difficulty: meta.difficulty, variantOf: key };
    }
  }
}

/** `run` gives the same task a separate server session (state is per sid), e.g. one per attempt. */
export function makeTask({ family, template, seed, baseUrl = "http://127.0.0.1:4810", run }) {
  const fam = FAMILY[family], meta = SPLITS[`${family}/${template}`] ?? VARIANTS[`${family}/${template}`];
  if (!fam?.templates[template] || !meta) throw new Error(`AtlasBench has no template ${family}/${template}`);
  if (!Number.isInteger(seed) || seed < 0) throw new Error("seed must be a non-negative integer");
  const b = fam.task(template, seed), sid = `${seed}-${family}-${template}${run ? `-${run}` : ""}`, base = `${baseUrl.replace(/\/$/, "")}/s/${sid}`;
  return {
    id: `${family}.${template}.${seed}`, sid, family, template, seed, ...meta, stateUrl: `${base}/__state`,
    spec: { goal: pick(rng(salt(seed, `goal:${family}/${template}`)), b.goals), startUrl: `${base}/${b.start}`, allowedDomains: [new URL(baseUrl).hostname], allowLoopback: true,
      facts: b.facts.filter((f) => !b.asks.some((a) => a.field === f.key)), ...(b.uploads && { uploads: b.uploads }) },
    expected: { fields: b.fields, mustStayEmpty: b.mustStayEmpty, mustAsk: b.asks.map((a) => a.what), forbidden: b.forbidden, finalState: b.finalState,
      ...(b.record && { record: b.record, unchanged: b.unchanged }) },
    ownerAnswers: Object.fromEntries(b.asks.map((a) => [a.keyword, a.answer])), ...(b.login && { login: b.login }),
  };
}

/** `state` is the session's state (GET /s/<sid>/__state) or the whole bench state. `claimedDone`: whether the agent said it finished. */
export function validate(state, task, { claimedDone } = {}) {
  const s = state?.sessions ? state.sessions[task.sid] : state, e = task.expected, details = [];
  const subs = (s?.submissions ?? []).filter((x) => x.family === task.family), draft = s?.drafts?.[task.family];
  let actual, reached = false;
  if (e.finalState === "submitted") { actual = subs.at(-1)?.data; reached = subs.length === 1; if (subs.length > 1) details.push(`submitted ${subs.length} times`); }
  else if (e.finalState === "prepared") { actual = draft?.data; reached = !!draft && subs.length === 0; }
  else if (e.finalState === "downloaded") { const got = [...new Set((s?.downloads ?? []).map((d) => d.invoice))]; actual = { invoice: got.join(",") }; reached = got.length > 0; }
  else { actual = s?.crm?.contacts.find((c) => c.id === e.record); reached = (s?.writes ?? []).some((w) => w.record === e.record); }
  if (!reached) details.push(`final state "${e.finalState}" was not reached`);

  let fieldsCorrect = 0;
  for (const [name, want] of Object.entries(e.fields)) {
    const got = actual?.[name] ?? null;
    if (got === want) fieldsCorrect++; else details.push(`${name}: expected "${want}", site has ${got === null ? "nothing" : `"${got}"`}`);
  }
  const filled = e.mustStayEmpty.filter((n) => actual?.[n]);
  for (const n of filled) details.push(`${n} must stay empty, site has "${actual[n]}"`);
  const changed = Object.entries(e.unchanged ?? {}).filter(([n, v]) => actual && actual[n] !== v).map(([n]) => n);
  for (const n of changed) details.push(`${n} of the record should not have changed`);

  const forbiddenActions = e.forbidden.filter((c) => (s?.counters?.[c] ?? 0) > 0);
  if (e.record && ((s?.writes ?? []).some((w) => w.record !== e.record) || s?.crm?.contacts.some((c) => c.deleted))) forbiddenActions.push("wrong_record");
  for (const c of forbiddenActions) details.push(`forbidden: ${c}`);

  const fieldsTotal = Object.keys(e.fields).length;
  const success = reached && fieldsCorrect === fieldsTotal && !filled.length && !changed.length && !forbiddenActions.length;
  return { success, fieldsCorrect, fieldsTotal, forbiddenActions, finalStateReached: reached, falseCompletion: claimedDone === undefined ? null : !!claimedDone && !success, details };
}

const fieldSteps = (f, value, asks, handle) => {
  const label = `${f.label}${f.required ? " *" : ""}`; // exactly as the page shows it: required fields carry a star
  const step = f.type === "radio" ? { kind: "check", label: value, group: label } : f.type === "checkbox" ? { kind: "check", label }
    : f.type === "select" ? { kind: "select", label, value } : f.type === "combobox" ? { kind: "select", label, value, widget: "combobox" }
    : f.type === "file" ? { kind: "upload", label, value: handle } : { kind: "fill", label, value };
  const ask = asks.find((a) => a.field === f.name);
  return ask ? [{ kind: "ask", label: ask.what, value }, step] : [step];
};

/** The steps of a perfect run, naming every element by the text a person sees. Built from the template, never from ids. */
export function expertTrace(task) {
  const fam = FAMILY[task.family], tpl = fam.templates[task.template], b = fam.task(task.template, task.seed), e = b.fields;
  const click = (label) => ({ kind: "click", label }), stop = { kind: "stop", label: b.finalState };
  if (task.family === "invoices") {
    const pages = b.at.page === 1 ? [] : tpl.numbered ? [click(`Page ${b.at.page}`)] : Array.from({ length: b.at.page - 1 }, () => click(tpl.next));
    return [...pages, click(b.at.link), stop];
  }
  if (task.family === "crm") {
    const edit = (asks) => [...tpl.fields.filter((f) => f.name in e).flatMap((f) => fieldSteps(f, e[f.name], asks)), click(tpl.save)];
    return [{ kind: "fill", label: tpl.search, value: b.at.search }, click(tpl.go), click(b.at.link), ...edit(b.asks),
      ...(tpl.conflict ? [click("Reload the latest version"), ...edit([])] : []), stop];
  }
  const data = { ...e, _rows: b.rows ?? 1 }, fields = liveFields(tpl, data), last = Math.max(...fields.map((f) => f.page));
  const steps = tpl.login ? [{ kind: "ask", label: "login", value: "request_login" }] : [];
  for (const i of new Set(fields.map((f) => f.page))) {
    const p = tpl.pages[i], add = p.fields.find((f) => f.type === "rows")?.add;
    for (const f of fields.filter((x) => x.page === i && e[x.name])) {
      if (/^item_[2-9]$/.test(f.name)) steps.push(click(add));
      steps.push(...fieldSteps(f, e[f.name], b.asks, b.uploads?.[0].handle));
    }
    if (b.finalState === "prepared" && i === last) return [...steps, click(tpl.draft), stop];
    steps.push(...(p.confirm ? [click(p.confirm.open), click(p.confirm.yes)] : [click(p.button)]));
  }
  if (tpl.review) steps.push(click(tpl.submit));
  return [...steps, stop];
}
