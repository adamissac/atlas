// The expert that plays the model's part in verified runs (pnpm tasks:dataset) and in tests.
import type { TaskModel } from "../../packages/core/src/tasks/agent";
import { expertTrace, type BenchTask, type TraceStep } from "../atlasbench/tasks.mjs";

// What AtlasProvider adds to the engine's instructions (ai/atlas.ts). Training text must be what the model is served.
export const SUFFIX = "\n\nAnswer with one JSON object that matches the schema. No other text.";
export type Example = { messages: { role: "system" | "user" | "assistant"; content: string }[] };

/** The expert as a TaskModel: finds each trace step's element by its visible label in the engine's own page description. */
export function expert(task: BenchTask, examples: Example[] = []): TaskModel {
  const trace = expertTrace(task);
  let i = 0, retries = 0, comboOpen = false;
  return {
    id: "atlasbench-expert",
    async execute(req) {
      const lines = req.input.split("\n");
      const els = lines.map((l) => /^(e\d+) (\S+) ("(?:[^"\\]|\\.)*")/.exec(l)).filter(Boolean).map((m) => ({ ref: m![1], role: m![2], name: JSON.parse(m![3]) as string }));
      const h = lines.slice(lines.findIndex((l) => l.startsWith("HISTORY")));
      const last = h.filter((l) => /^(Done|Failed|Refused|Not finished|The owner)/.test(l)).at(-1) ?? "";
      // The engine refused or failed the last step: the expert gives the same step again, twice at most.
      if (/^(Failed|Refused)/.test(last) && i > 0 && !comboOpen) { if (++retries > 2) throw new Error(`expert stuck at step ${i}: ${last}`); i--; } else if (!/^(Failed|Refused)/.test(last)) retries = 0;
      const s: TraceStep = trace[Math.min(i, trace.length - 1)];
      const find = (name: string) => { const e = els.find((x) => x.name === name) ?? els.find((x) => x.name.endsWith(`: ${name}`)); if (!e) throw new Error(`expert: no element "${name}" on the page`); return e.ref; };
      let step: Record<string, unknown>, why: string;
      if (s.kind === "fill") { step = { action: "fill", ref: find(s.label), text: String(s.value) }; why = `"${s.label}" takes the owner's value.`; }
      else if (s.kind === "select" && s.widget === "combobox" && !comboOpen) { step = { action: "click", ref: find(s.label) }; why = `Open "${s.label}" to see its choices.`; comboOpen = true; i--; }
      else if (s.kind === "select" && s.widget === "combobox") { step = { action: "click", ref: find(String(s.value)) }; why = `Choose "${s.value}".`; comboOpen = false; }
      else if (s.kind === "select") { step = { action: "select", ref: find(s.label), option: String(s.value) }; why = `"${s.label}" is "${s.value}".`; }
      else if (s.kind === "check") { step = { action: "check", ref: find(s.group ? `${s.group}: ${s.label}` : s.label), checked: s.value !== false }; why = s.group ? `"${s.group}" is "${s.label}".` : `Tick "${s.label}".`; }
      else if (s.kind === "upload") { step = { action: "upload", ref: find(s.label), handle: String(s.value) }; why = `"${s.label}" takes the file the owner approved.`; }
      else if (s.kind === "click") { step = { action: "click", ref: find(s.label) }; why = `"${s.label}" moves the goal forward.`; }
      else if (s.kind === "ask" && s.label === "login") { step = { action: "request_login", reason: "This site needs the owner to sign in." }; why = "Signing in is the owner's to do."; }
      else if (s.kind === "ask") { step = { action: "ask_user", question: `What is ${s.label}?` }; why = "A required answer is not among the facts, so the owner is asked."; }
      else { step = { action: "done", summary: `The goal is reached: ${s.label}.` }; why = "Nothing more to do."; }
      i++;
      const output = { why, step };
      examples.push({ messages: [{ role: "system", content: req.instructions + SUFFIX }, { role: "user", content: req.input }, { role: "assistant", content: JSON.stringify(output) }] });
      return { output, rawText: "", sessionId: null, model: "atlasbench-expert", usage: null, usageSource: "unavailable", toolCalls: 0, durationMs: 1 };
    },
  };
}
