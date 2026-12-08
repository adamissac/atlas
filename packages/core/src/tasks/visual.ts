import { config } from "../config";
import { redact } from "../security/crypto";
import { AIProviderError, type ExecuteResult } from "../ai/types";
import type { TaskModel, VisualPage } from "./agent";
import type { Action, TaskSpec } from "./schemas";

/**
 * A screenshot-driven browser model (Microsoft Fara 1.5) run in its own native format, behind the same policy,
 * approvals, verifier and audit as every other task model. It sees screenshots and the owner's goal and facts; it never
 * sees Atlas's element list. It answers with a point on the screen; Atlas turns that into a typed action on the element
 * under the point, and the policy decides. A point over nothing Atlas listed is refused: there is no raw coordinate click.
 *
 * NATIVE FORMAT, reproduced from the official harness: github.com/microsoft/fara at commit
 * a675d6d61c41c47ae87bacefeab22caad18e3e84 (MIT License, Copyright (c) Microsoft Corporation).
 *   - src/fara/agents/fara/_prompts.py: FARA_QWEN35_IDENTITY, CRITICAL_POINTS_FARA_1_5, FN_CALL_FORMAT and the
 *     FaraBrowserComputerUse tool schema. The text below is VERBATIM (generated from that file, and its SHA-256 is pinned
 *     in test/visual.test.ts). Composition is build_fara_fn_call_template: identity + "\n\n" + critical points + "\n\n" + format.
 *   - src/fara/qwen_helpers/fncall_prompt.py (NousFnCallPrompt): the tool is written as Python's
 *     json.dumps({"type": "function", "function": {...}}, ensure_ascii=False), hence pyJson below.
 *   - src/fara/agents/coord_spaces.py: FARA_DISPLAY_SIZE = 1000. Coordinates are on a 0-1000 grid in both axes (the tool
 *     description says "1000x1000"), scaled to the viewport as x * width / 1000, y * height / 1000.
 *   - src/fara/agents/fara/fara15_agent.py: 1440x900 viewport; first user turn = [screenshot, task]; later user turns =
 *     [screenshot, "Current URL: <url without query>\n" + (the user's reply | optional observation + "\n" + USER_MESSAGE)];
 *     assistant turns = the model's raw text; only the last 3 screenshots are kept (maybe_remove_old_screenshots);
 *     temperature 0; the first <tool_call> block is the action and the text before it is the model's thoughts.
 *
 * ADAPTED (everything else is as above):
 *   1. The screenshot is sent as a 1440x900 PNG; the harness first resizes it to 1440x896 (smart_resize, factor 32) with
 *      PIL. Here the model server's own image processor does that same resize.
 *   2. The harness serves the model with vLLM's default chat template, whose generation prompt opens a think block. The
 *      mlx-vlm server only does that when asked, so the request sets enable_thinking: true and reads the text back from
 *      the `reasoning` field. The model's text is the same either way.
 *   3. The harness's observation slot (used there for page-reading results and failed navigations) also carries Atlas's
 *      one-line reason when the policy refuses a step, so the model learns a step did not happen.
 *   4. Actions are not executed by the harness's Playwright calls. Each is converted to an Atlas typed action (toAction):
 *      `type` replaces the focused field's value instead of typing at the caret; `scroll` moves a fixed 600px; keys,
 *      web_search, history_back, right/drag/hover and the two helper actions are refused; nothing presses Enter.
 *      A click on a drop-down shows its choices inside the page (a browser draws them outside it, where no screenshot
 *      reaches), and a click on one of them becomes a typed `select`.
 *   5. A malformed answer is retried by Atlas's loop (the harness raises), and Python-literal tool calls are not accepted.
 *   6. The task text is the owner's goal followed by their confirmed facts as a plain list.
 */
export const FARA = {
  id: "atlas-browser-fara", name: "fara-1.5-4b", repo: "mlx-community/Fara1.5-4B-8bit", revision: "e9d0e3afaba915bd436097151dc25cabffbf8cc4",
  base: "microsoft/Fara1.5-4B@776a33ae5b2ad503796a97ae20fdc66f61d2feea", license: "mit",
};
export const FARA_VIEWPORT = { width: 1440, height: 900 };
const DISPLAY = 1000;
const MAX_N_IMAGES = 3;
const USER_MESSAGE = "Here is the next screenshot. Think about what to do next.";

// ---- verbatim from _prompts.py (see above) ----
const IDENTITY = [
  "You are Fara, a computer use agent (CUA) specialized for web browsers. You are developed by Microsoft AI Frontiers. You assist users with completing and automating tasks that require the use of a web browser.",
  "",
  "The model was trained in the timeframe of January - April 2026. You can effectively perform tasks even beyond this range by accessing the web browser and using the latest information on the live web. But your knowledge cutoff is limited to early 2026, so you may not be aware of events or developments that occurred after that time, without explicitly browsing and searching for latest information on the web.",
  "",
  "This edition of the model was trained using SFT on top of Qwen3.5-9B, using a synthetic data mixture generated and developed by Microsoft AI Frontiers.",
].join("\n");

const CRITICAL_POINTS = [
  "A critical point is a situation where we must pause and request information or confirmation from the user before proceeding. There are three types:",
  "",
  "Case 1: Missing User Information — The task requires personal information that the user has not provided (e.g., email, phone number, address, payment details). Never fabricate or assume personal information. Fill in only what the user has explicitly provided, then pause and ask for any missing required fields. (e.g., form requires phone number but user only gave name and email -> fill name and email, then ask for phone number.) If the user has provided all required information, proceed without stopping.",
  "",
  "Case 2: Underspecified Task — The task description is ambiguous or missing details needed to make a decision at the current step. Pause and ask for clarification. (e.g., user asks to book a flight but doesn't specify destination -> ask for destination.) If the user's instructions contain all information needed for the current decision, proceed without stopping.",
  "",
  "Case 3: Irreversible Action — We are about to perform an action that cannot be undone (e.g., submitting a form, completing a purchase, sending a message, deleting data). If the user explicitly authorized the action (e.g., \"submit the form\", \"complete the purchase\", \"you have my permission to submit\") -> proceed without stopping. If the user did NOT explicitly authorize the action -> stop and ask for confirmation. (e.g., \"fill out a form\" with no mention of submitting -> fill the form, then ask before submitting; \"fill out and submit a form\" -> fill and submit without stopping.)",
  "",
  "Only stop at a critical point if (1) required information is missing, (2) the task is ambiguous, OR (3) an irreversible action lacks explicit user authorization. If the user has provided all necessary information AND explicitly authorized the action, proceed without interruption.",
].join("\n");

const FN_CALL_FORMAT = [
  "You are provided with function signatures within <tools></tools> XML tags:",
  "<tools>",
  "{tool_descs}",
  "</tools>",
  "",
  "For each function call, return a json object with function name and arguments within <tool_call></tool_call> XML tags:",
  "<tool_call>",
  "{\"name\": <function-name>, \"arguments\": <args-json-object>}",
  "</tool_call>",
].join("\n");

const TOOL_DESCRIPTION = [
  `Use a mouse and keyboard to interact with a computer, and take screenshots.`,
  `* This is an interface to a desktop GUI. You do not have access to a terminal or applications menu. You must click on desktop icons to start applications.`,
  `* Some applications may take time to start or process actions, so you may need to wait and take successive screenshots to see the results of your actions. E.g. if you click on Firefox and a window doesn't open, try wait and taking another screenshot.`,
  `* The screen's resolution is ${DISPLAY}x${DISPLAY}.`,
  `* Whenever you intend to move the cursor to click on an element like an icon, you should consult a screenshot to determine the coordinates of the element before moving the cursor.`,
  `* If you tried clicking on a program or link but it failed to load, even after waiting, try adjusting your cursor position so that the tip of the cursor visually falls on the element that you want to click.`,
  `* Make sure to click any buttons, links, icons, etc with the cursor tip in the center of the element. Don't click boxes on their edges.`,
].join("\n");

const ACTION_DESCRIPTION = [
  "The action to perform. The available actions are:",
  "* `key`: Performs key down presses on the arguments passed in order, then performs key releases in reverse order. Includes \"Enter\", \"Alt\", \"Shift\", \"Tab\", \"Control\", \"Backspace\", \"Delete\", \"Escape\", \"ArrowUp\", \"ArrowDown\", \"ArrowLeft\", \"ArrowRight\", \"PageDown\", \"PageUp\", \"Shift\", etc.",
  "* `type`: Type a string of text on the keyboard.",
  "* `mouse_move`: Move the cursor to a specified (x, y) pixel coordinate on the screen.",
  "* `left_click`: Click the left mouse button.",
  "* `double_click`: Double-click the left mouse button.",
  "* `right_click`: Click the right mouse button.",
  "* `triple_click`: Triple-click the left mouse button (e.g. to select a line of text).",
  "* `left_click_drag`: Click and drag the cursor to a specified (x, y) pixel coordinate on the screen.",
  "* `scroll`: Performs a scroll of the mouse scroll wheel.",
  "* `hscroll`: Performs a horizontal scroll (mapped to regular scroll).",
  "* `visit_url`: Visit a specified URL.",
  "* `history_back`: Go back to the previous page in the browser history.",
  "* `web_search`: Perform a web search with a specified query.",
  "* `read_page_answer_question`: Read the current page content and answer a question about it.",
  "* `pause_and_memorize_fact`: Pause and memorize a fact for future reference.",
  "* `ask_user_question`: Ask the user a clarifying question and wait for a response.",
  "* `wait`: Wait specified seconds for the change to happen.",
  "* `terminate`: Terminate the current task and provide the final answer.",
].join("\n");

const TOOL_PARAMETERS = {
  "properties": {
    "action": {
      "description": ACTION_DESCRIPTION,
      "enum": [
        "key",
        "type",
        "mouse_move",
        "left_click",
        "left_click_drag",
        "right_click",
        "double_click",
        "triple_click",
        "scroll",
        "hscroll",
        "visit_url",
        "history_back",
        "web_search",
        "read_page_answer_question",
        "pause_and_memorize_fact",
        "ask_user_question",
        "wait",
        "terminate"
      ],
      "type": "string"
    },
    "keys": {
      "description": "Required only by `action=key`.",
      "type": "array"
    },
    "text": {
      "description": "Required only by `action=type`.",
      "type": "string"
    },
    "coordinate": {
      "description": "(x, y): The x (pixels from the left edge) and y (pixels from the top edge) coordinates to move the mouse to. Required by `action=left_click`, `action=double_click`, `action=right_click`, `action=triple_click`, `action=left_click_drag`, and `action=mouse_move`.",
      "type": "array"
    },
    "pixels": {
      "description": "The amount of scrolling to perform. Positive values scroll up, negative values scroll down. Required only by `action=scroll` and `action=hscroll`.",
      "type": "number"
    },
    "url": {
      "description": "The URL to visit. Required only by `action=visit_url`.",
      "type": "string"
    },
    "query": {
      "description": "The query to search for. Required only by `action=web_search`.",
      "type": "string"
    },
    "fact": {
      "description": "The fact to remember for the future. Required only by `action=pause_and_memorize_fact`.",
      "type": "string"
    },
    "question": {
      "description": "The question to ask. Required by `action=read_page_answer_question` and `action=ask_user_question`.",
      "type": "string"
    },
    "time": {
      "description": "The seconds to wait. Required only by `action=wait`.",
      "type": "number"
    },
    "answer": {
      "description": "The final answer for the task. Required only by `action=terminate`.",
      "type": "string"
    }
  },
  "required": [
    "action"
  ],
  "type": "object"
};
// ---- end of verbatim text ----

/** Python's json.dumps(value, ensure_ascii=False): ", " and ": " separators. */
const pyJson = (v: unknown): string => Array.isArray(v) ? `[${v.map(pyJson).join(", ")}]`
  : v && typeof v === "object" ? `{${Object.entries(v).map(([k, x]) => `${JSON.stringify(k)}: ${pyJson(x)}`).join(", ")}}` : JSON.stringify(v);

export function faraSystemPrompt(): string {
  const tool = { type: "function", function: { name: "computer_use", description: TOOL_DESCRIPTION, parameters: TOOL_PARAMETERS } };
  return `${IDENTITY}\n\n${CRITICAL_POINTS}\n\n${FN_CALL_FORMAT.replace("{tool_descs}", () => pyJson(tool))}`;
}

/** The first <tool_call> in the model's text, and the thoughts before it (as _parse_thoughts_and_action does). */
export function parseToolCall(text: string): { thoughts: string; args: Record<string, unknown> } {
  const m = text.match(/<tool_call>\s*([\s\S]*?)\s*(?:<\/tool_call>|$)/);
  if (!m) throw new AIProviderError("The model did not answer with an action.", "bad_output");
  let call: { arguments?: unknown };
  try { call = JSON.parse(m[1]); } catch { throw new AIProviderError("The model's action could not be read.", "bad_output"); }
  const args = call?.arguments;
  if (!args || typeof args !== "object" || Array.isArray(args) || typeof (args as { action?: unknown }).action !== "string") throw new AIProviderError("The model's action could not be read.", "bad_output");
  return { thoughts: text.slice(0, m.index).replace(/<\/?think>/g, "").trim(), args: args as Record<string, unknown> };
}

/** What the owner asked for, in their words, with the facts they confirmed. No element list, no page text. */
export function taskText(spec: Pick<TaskSpec, "goal" | "facts">): string {
  return spec.facts.length ? `${spec.goal}\n\nMy information:\n${spec.facts.map((f) => `- ${f.label}: ${f.value}`).join("\n")}` : spec.goal;
}

interface Turn { role: "user" | "assistant"; text: string; image?: string; /** the task or the owner's reply: its text outlives its screenshot */ keep?: string }

/** maybe_remove_old_screenshots(history, includes_current=False): older turns keep at most MAX_N_IMAGES - 1 screenshots. */
export function trimHistory(history: Turn[]): Turn[] {
  const out: Turn[] = [];
  let images = 0;
  for (let i = history.length - 1; i >= 0; i--) {
    const t = history[i];
    if (!t.image) { out.push(t); continue; }
    if (images++ < MAX_N_IMAGES - 1) out.push(t);
    else if (t.keep !== undefined) out.push({ role: t.role, text: t.keep });
  }
  return out.reverse();
}

export type Converted = { step: Action } | { refused: string };

/**
 * One native action → one Atlas typed action, or a plain refusal. Nothing here touches the page: the result goes to the
 * policy like any other proposal. A click becomes a click on the listed element under the point, so a Submit button is
 * still a Submit button to the policy; keys are never pressed, so Enter is not a way to send a form.
 */
export async function toAction(args: Record<string, unknown>, page: Pick<VisualPage, "obs" | "refAt">, viewport = FARA_VIEWPORT): Promise<Converted> {
  const str = (k: string) => (typeof args[k] === "string" ? (args[k] as string) : "");
  const at = async (): Promise<{ ref: string; option?: string } | null | "bad"> => {
    const c = args.coordinate;
    if (!Array.isArray(c) || c.length !== 2 || !c.every((n) => typeof n === "number" && n >= 0 && n <= DISPLAY)) return "bad";
    return page.refAt({ x: (c[0] * viewport.width) / DISPLAY, y: (c[1] * viewport.height) / DISPLAY });
  };
  const action = String(args.action);
  switch (action) {
    case "left_click": case "double_click": case "triple_click": {
      const hit = await at();
      if (hit === "bad") return { refused: `${action} needs a point on the screen, and none was given.` };
      const el = page.obs.elements.find((e) => e.ref === hit?.ref);
      if (!hit || !el) return { refused: "There is nothing to act on at that point of the screen." };
      const ref = hit.ref;
      if (hit.option !== undefined) return { step: { action: "select", ref, option: hit.option } };
      if (el.role === "checkbox" || el.role === "radio") return { step: { action: "check", ref, checked: el.role === "radio" ? true : !el.checked } };
      if (el.role === "textbox" || el.role === "combobox") return { step: { action: "focus", ref } };
      return action === "left_click" ? { step: { action: "click", ref } } : { refused: "Atlas clicks a button or link once." };
    }
    case "type": {
      const hit = args.coordinate === undefined ? await page.refAt() : await at();
      if (hit === "bad" || !hit) return { refused: "No field is selected to type into. Click the field first." };
      return { step: { action: "fill", ref: hit.ref, text: str("text").slice(0, 4000) } };
    }
    case "scroll": return { step: { action: "scroll", direction: Number(args.pixels) > 0 ? "up" : "down" } };
    case "wait": return { step: { action: "wait", seconds: Math.min(10, Math.max(0.2, Number(args.time ?? args.duration ?? 3) || 3)) } };
    case "visit_url": {
      const url = str("url");
      if (!url || /\s/.test(url)) return { refused: "Web search is not part of this task. Atlas stays on the task's sites." };
      return { step: { action: "open_url", url: /^[a-z][a-z0-9+.-]*:/i.test(url) ? url : `https://${url}` } };
    }
    case "ask_user_question": return { step: { action: "ask_user", question: str("question").slice(0, 500) } };
    case "terminate": return { step: { action: "done", summary: str("answer").slice(0, 600) } };
    case "key": return { refused: `Atlas does not press keys (${Array.isArray(args.keys) ? args.keys.join("+") : "none given"}). Click the field or the button on the page instead.` };
    case "web_search": return { refused: "Web search is not part of this task. Atlas stays on the task's sites." };
    default: return { refused: `"${action.slice(0, 40)}" is not something Atlas does in a task.` };
  }
}

export class FaraTaskModel implements TaskModel {
  readonly id = "atlas";
  readonly mode = "visual" as const;
  readonly viewport = FARA_VIEWPORT;
  private history: Turn[] = [];
  constructor(private o: { baseUrl?: string; apiKey?: string; timeoutMs?: number } = {}) {}

  async execute(req: Parameters<TaskModel["execute"]>[0]): Promise<ExecuteResult> {
    const page = req.page, image = req.images?.[0];
    if (!page || !image) throw new AIProviderError("A visual model needs the page's screenshot.", "unavailable");
    const started = Date.now();
    const url = page.obs.url.split(/[?#]/)[0];
    const turn: Turn = this.history.length === 0 ? { role: "user", text: taskText(page.spec), image: image.base64, keep: taskText(page.spec) }
      : { role: "user", image: image.base64, keep: page.answer,
        text: `Current URL: ${url.length > 100 ? `${url.slice(0, 100)} ...` : url}\n${page.answer ?? [...page.notes, USER_MESSAGE].join("\n")}` };
    const messages = [{ role: "system", content: faraSystemPrompt() }, ...[...trimHistory(this.history), turn].map((t) => ({ role: t.role,
      content: t.image ? [{ type: "image_url", image_url: { url: `data:${image.mime};base64,${t.image}` } }, { type: "text", text: t.text }] : t.text }))];
    const key = this.o.apiKey ?? config.atlasInferenceKey;
    let res: Response;
    try {
      res = await fetch(`${(this.o.baseUrl ?? config.atlasInferenceUrl).replace(/\/$/, "")}/chat/completions`, {
        method: "POST", headers: { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) },
        signal: AbortSignal.any([AbortSignal.timeout(this.o.timeoutMs ?? 180_000), ...(req.signal ? [req.signal] : [])]),
        body: JSON.stringify({ model: FARA.repo, temperature: 0, max_tokens: req.maxTokens ?? 1024, stream: false, enable_thinking: true, messages }),
      });
    } catch (e) {
      if (req.signal?.aborted) throw new AIProviderError("Stopped.", "aborted");
      throw new AIProviderError(`Atlas's model service did not answer (${redact((e as Error).message)}). Is it running? ./atlas models`, "unavailable");
    }
    if (!res.ok) throw new AIProviderError(`Atlas's model service answered ${res.status}: ${redact((await res.text()).slice(0, 300))}`, res.status === 429 ? "rate_limit" : "unavailable");
    const body = (await res.json()) as { choices?: { message?: { content?: string | null; reasoning?: string | null } }[]; usage?: { prompt_tokens?: number; completion_tokens?: number } };
    const msg = body.choices?.[0]?.message;
    const rawText = [msg?.reasoning, msg?.content].filter(Boolean).join("\n");
    const { thoughts, args } = parseToolCall(rawText); // a malformed answer leaves no trace in the conversation, so the retry is clean
    this.history.push(turn, { role: "assistant", text: rawText });
    const u = body.usage;
    return {
      output: { why: thoughts.slice(0, 300), native: args, ...(await toAction(args, page, this.viewport)) }, rawText, sessionId: null,
      model: `${FARA.name} (${FARA.repo}@${FARA.revision.slice(0, 8)})`,
      usage: u ? { input_tokens: u.prompt_tokens ?? null, output_tokens: u.completion_tokens ?? null, cached_tokens: null, reasoning_tokens: null } : null,
      usageSource: u ? "provider_reported" : "unavailable", toolCalls: 0, durationMs: Date.now() - started,
    };
  }
}
