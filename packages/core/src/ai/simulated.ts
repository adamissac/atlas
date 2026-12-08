import type { AIProvider, Capabilities, ExecuteRequest, ExecuteResult } from "./types";
import { guessPurpose, guessRelationship, guessSoftAsk } from "../domain/prompt";

/**
 * Deterministic provider for automated tests and offline demos. Output is obviously fictional
 * (“Simulated University”, example.edu) and the provider is only available when
 * ATLAS_ENABLE_SIMULATED_PROVIDERS=1. It is never used to present real research.
 */
const NAMES = ["Alpha", "Bravo", "Charlie", "Delta", "Echo"];

export class SimulatedProvider implements AIProvider {
  readonly id = "simulated" as const;
  calls = 0;
  failNext: null | "rate_limit" | "bad_output" | "email_error" = null;

  getCapabilities(): Capabilities {
    return { persistentSessions: true, resumeSessions: true, streamingEvents: true, structuredOutput: true, webSearch: false, interrupt: true, usageReporting: "none", costReporting: "none", subscriptionBased: false, unsupported: ["Produces fictional data for testing only"] };
  }

  async validateConnection() {
    return { ok: true, detail: "Simulated provider (test data only)" };
  }

  async execute(req: ExecuteRequest): Promise<ExecuteResult> {
    this.calls++;
    const f = this.failNext;
    this.failNext = null;
    if (f === "rate_limit") {
      const { AIProviderError } = await import("./types");
      throw new AIProviderError("Simulated rate limit", "rate_limit", 60);
    }
    if (f === "email_error" && req.schemaName !== "personalized_email") this.failNext = f; // keep it for the email call
    if (f === "email_error" && req.schemaName === "personalized_email") {
      const { AIProviderError } = await import("./types");
      throw new AIProviderError("Simulated generation failure", "other");
    }
    await req.onEvent?.({ type: "tool.web_search", message: "Simulated search (no network)" });
    const session = req.sessionId ?? `sim-${Math.random().toString(36).slice(2, 10)}`;
    let output: unknown;
    if (req.schemaName === "research_candidates") {
      const seen = Number(req.input.match(/ALREADY_SEEN_COUNT: (\d+)/)?.[1] ?? 0);
      const max = Number(req.input.match(/MAX_CANDIDATES: (\d+)/)?.[1] ?? 2);
      const total = 5;
      const n = Math.max(0, Math.min(max, total - seen));
      output = {
        search_summary: `Simulated search returned ${n} candidates`,
        exhausted: seen + n >= total,
        sources_to_explore: seen === 0 ? [{ kind: "institution", name: "Simulated University", url: "https://example.edu" }, { kind: "lab", name: "Simulated Optimization Lab", url: null }] : [],
        candidates: Array.from({ length: n }, (_, i) => {
          const k = seen + i + 1;
          const nm = NAMES[(k - 1) % NAMES.length];
          return {
            full_name: `Simulated Researcher ${nm}`,
            organization: "Simulated University",
            department: "Department of Computer Science",
            role: "Assistant Professor",
            profile_url: `https://example.edu/people/researcher-${k}`,
            email: `researcher${k}@example.edu`,
            email_source_url: `https://example.edu/people/researcher-${k}`,
            research_interests: ["optimization for deep learning", "distributed training"],
            // Discovery is the light pass: papers come from the closer look ("research_person") below.
            publications: [],
            claims: [
              { claim: `Simulated Researcher ${nm} is an Assistant Professor at Simulated University`, source_url: `https://example.edu/people/researcher-${k}`, source_title: "Faculty page", evidence: "Listed as Assistant Professor", confidence: 0.95 },
            ],
            relevance_score: 90 - k,
            alignment_rationale: "Fictional alignment rationale for tests.",
            eligibility_notes: "Lab page mentions undergraduate researchers (simulated).",
            remote_notes: null,
            opportunity_type: "speculative",
          };
        }),
      };
    } else if (req.schemaName === "research_person") {
      const k = Number(req.input.match(/researcher-(\d+)/)?.[1] ?? 1);
      output = {
        research_interests: ["optimization for deep learning", "distributed training"],
        publications: [{ title: `Simulated Study ${k} of Adaptive Optimizers`, url: `https://example.edu/papers/${k}`, year: 2025, venue: "Simulated Conference", summary: "A fictional paper used for automated tests." }],
        claims: [{ claim: `Authored “Simulated Study ${k} of Adaptive Optimizers”`, source_url: `https://example.edu/papers/${k}`, source_title: "Paper", evidence: "Author list", confidence: 0.9 }],
        alignment_rationale: "Fictional alignment rationale for tests.",
      };
    } else if (req.schemaName === "research_findings") {
      const seen = Number(req.input.match(/ALREADY_SEEN_COUNT: (\d+)/)?.[1] ?? 0);
      const max = Number(req.input.match(/MAX_RESULTS: (\d+)/)?.[1] ?? 2);
      const opp = /currently open OPPORTUNITIES/.test(req.input);
      const total = 5;
      const n = Math.max(0, Math.min(max, total - seen));
      output = {
        search_summary: `Simulated search returned ${n} results`,
        exhausted: seen + n >= total,
        sources_to_explore: seen === 0 ? [{ name: "Simulated Archive", url: "https://example.org/archive" }] : [],
        results: Array.from({ length: n }, (_, i) => {
          const k = seen + i + 1;
          return {
            title: opp ? `Simulated Fellowship ${k}` : `Simulated Finding ${k}`,
            summary: "Fictional result used for automated tests.",
            url: `https://example.org/${opp ? "programs" : "reports"}/${k}`,
            source_title: "Simulated source",
            evidence: `This simulated page describes result number ${k} in detail.`,
            confidence: 0.8,
            organization: opp ? "Simulated Foundation" : null,
            deadline: opp ? `2027-0${(k % 9) + 1}-15` : null,
            location: opp ? "Remote" : null,
            eligibility: opp ? "Undergraduates (simulated)" : null,
          };
        }),
      };
    } else if (req.schemaName === "personalized_email") {
      const name = req.input.match(/RECIPIENT_NAME: (.+)/)?.[1] ?? "Professor";
      const paper = req.input.match(/PAPER_TITLE: (.+)/)?.[1] ?? "your recent work";
      const last = name.split(" ").pop();
      output = {
        subject: `Undergraduate research inquiry — ${paper}`.slice(0, 120),
        // Follows the purpose it was given, like a real writer: only a research-position email asks to get involved.
        body: /PURPOSE: a conversation about this person's work/.test(req.instructions)
          ? `Dear Professor ${last},\n\nI came across “${paper}” and was interested in how it approaches adaptive step sizes for large-scale training. It made me wonder: when do those methods stop being stable as models grow?\n\nIn a recent project I implemented and benchmarked several optimizers on small transformer models, so the question has been on my mind. I'd love to hear how you think about it, or have a short conversation if you have time.\n\nThank you so much for your time!`
          : `Dear Professor ${last},\n\nI am an undergraduate studying computer science and mathematics. I came across “${paper}” and was interested in how it approaches adaptive step sizes for large-scale training; the question of when those methods stay stable at scale is one I have been thinking about.\n\nIn a recent project I implemented and benchmarked several optimizers on small transformer models, which made me want to learn how these ideas are studied rigorously. I would be glad to help with implementations, experiments, benchmarking, or literature reviews.\n\nI understand you may not have openings, and if so I would still appreciate any advice on how an undergraduate could best contribute to this area. My résumé is attached.\n\nThank you so much for your time!`,
        personalization_points: [`References ${paper}`],
        profile_facts_used: ["Benchmarked optimizers on small transformer models (simulated)"],
        rationale: "Simulated email for tests.",
      };
    } else if (req.schemaName === "project_brief") {
      const brief = req.input.match(/## THE USER'S REQUEST[^\n]*\n([\s\S]*?)\n\n## /)?.[1] ?? "";
      const out = /e-?mail|reach out|prof|recruiter|contact/i.test(brief);
      output = {
        title: "Simulated project", workflow: out ? "outreach" : /internship|scholarship|job|apartment/i.test(brief) ? "opportunities" : "research",
        objective: `Simulated reading of: ${brief.slice(0, 200)}`, looking_for: out ? "professors" : null, where: null, topics: null, exclude: null, how_many: null,
        tone: /nice|warm|kind/i.test(brief) ? "very warm" : null, email_length: /\bshort\b/i.test(brief) ? "60-110 words" : null, instructions: "Simulated instructions for tests.",
        email_purpose: out ? (guessPurpose(brief) || "other") : null,
        audience: out ? "professors (simulated)" : null, relationship: out ? (guessRelationship(brief) || null) : null,
        desired_result: null, soft_ask: out ? (guessSoftAsk(brief) || null) : null,
        // "like the X one before": the first past project whose line mentions X (simulated stand-in for the model's judgement).
        based_on_project_id: (() => { const w = brief.match(/like the (\w+) (?:one|ones|project)/i)?.[1]; return w ? req.input.match(new RegExp(`- id ([0-9a-f-]{36}) \\|[^\\n]*${w}`, "i"))?.[1] ?? null : null; })(),
        assumptions: ["Simulated assumption"], question: /\bQUESTION_FOR_TESTS\b/.test(brief) ? "Which field do you mean?" : null,
        attach_resume: /attach\w* (my )?(latest )?(resume|cv)/i.test(brief), start_now: /\band start\b/i.test(brief),
      };
    } else if (req.schemaName === "intro_email") {
      const to = req.input.match(/greet them by first name \((.+?)\)/)?.[1] ?? "there";
      const target = req.input.match(/introduce the user to (.+?)(?: at |\.\n)/)?.[1] ?? "them";
      output = {
        subject: `Intro to ${target}?`,
        body: `Hi ${to},\n\nI hope the semester is going well. I am hoping to learn more about ${target}'s work, since it lines up with a project I have been working on. Would you be open to introducing us? I can send you a two-line blurb to forward so it takes no time.\n\nThanks either way,`,
        personalization_points: [], profile_facts_used: [], rationale: "Simulated intro ask for tests.",
      };
    } else if (req.schemaName === "find_email") {
      // Fictional: "BOUNCED: ada@old.example" → "ada.new@old.example"; an address with "nofind" in it gets nothing.
      const m = req.input.match(/BOUNCED: ([^@\s]+)@(\S+)/);
      output = m && !m[1].includes("nofind") ? { email: `${m[1]}.new@${m[2]}`, source_url: "https://example.org/people/new-address" } : { email: null, source_url: null };
    } else if (req.schemaName === "meeting_brief") {
      output = { who: "Simulated: works on training optimization (test data).", connect: ["Simulated link to your optimizer benchmarks"], questions: ["What are you working on now?", "What would help most this summer?", "Who else should I talk to?"], sources: [1, 99] };
    } else if (req.schemaName === "memory_extract") {
      output = { items: /sophomore/i.test(req.input) ? [{ kind: "fact", text: "Sophomore studying computer science" }, { kind: "preference", text: "Prefers short emails" }] : [] };
    } else if (req.schemaName === "edit_lesson") {
      output = /SPECIFIC/.test(req.input) ? { preference: null, why: "specific" } : { preference: "Keep emails under 120 words", why: "simulated" };
    } else if (req.schemaName === "assistant_turn") {
      // Reads only the last user line, like a keyword router. Real understanding is the real provider's job.
      // The message being answered is the last USER turn before TODAY; it can run over several lines (answers added under it).
      const convo = req.input.slice(0, Math.max(0, req.input.indexOf("\n## TODAY")));
      const at = convo.lastIndexOf("USER: ");
      const last = at < 0 ? "" : convo.slice(at + 6).replace(/\n {2}\(Atlas did:[\s\S]*$/, "").trim();
      const act = (type: string, text: string | null = null, extra: Record<string, unknown> = {}) => ({ type, target_id: null, text, scope: null, explicit: true, when: null, repeat: null, ...extra });
      const focus = last.match(/focus (?:more )?on (.+?)(?:\s+and\s+(?:don'?t|never)\b.*)?$/i);
      const oneOff = last.match(/^(?:write|email|send) (?:a |an )?(.*?)(?:email |note )?to (?:[^@\s]+ ){0,3}([\w.+-]+@[\w-]+(?:\.[\w-]+)+)/i);
      const actions =
        oneOff ? [act("write_email", `Thank you so much for your help this week. It made a real difference.`, { to: oneOff[2], subject: "Thank you" })]
        : /^reply\b/i.test(last) ? [act("draft_reply", "Thanks for your note. Thursday afternoon works well for me.")]
        : focus ? [act("change_focus", focus[1].trim()), ...(/don'?t mention|never mention/i.test(last) ? [act("never_mention", last.replace(/^.*mention\s*/i, ""), { scope: "project" })] : [])]
        : /\b(clear|delete|remove|get rid of)\b.*\b(emails|drafts)\b/i.test(last) ? [act("clear_unsent_drafts")]
        : /\b(do the (rest|others)|same for the (rest|others))\b/i.test(last) ? [act("revise_unsent_drafts", null)] // "like that": the change made just before
        : /\b(nicer|keep the question)\b/i.test(last) && !/all (the )?(unsent|drafts)/i.test(last) ? [act("revise_draft", last)] // an edit to this email, "dont mention" and all
        : /remember/i.test(last) ? [act("remember_preference", last.replace(/^.*remember( that)?\s*/i, ""), { scope: /this project/i.test(last) ? "project" : "everywhere" })]
        : /don'?t mention|never mention/i.test(last) ? [act("never_mention", last.replace(/^.*mention\s*/i, ""), { scope: /this project/i.test(last) ? "project" : "everywhere" })]
        : /shorter|rewrite|less formal/i.test(last) ? [act("revise_draft", last)]
        : /all (the )?(unsent|drafts)/i.test(last) ? [act("revise_unsent_drafts", last)]
        : /^pause/i.test(last) ? [act("pause_project")]
        : /^(resume|start)/i.test(last) ? [act("resume_project")]
        : /create a project|new project/i.test(last) ? [act("create_project", last)]
        : /no follow.?up/i.test(last) ? [act("no_follow_up")]
        : /follow up later/i.test(last) ? [act("follow_up_later", "10")]
        : /^remind me (\d{4}-\d{2}-\d{2})/i.test(last) ? [act("remind_me", last.match(/\d{4}-\d{2}-\d{2}/)![0])]
        : /^remind me to (.+) on (\d{4}-\d{2}-\d{2})( every (week|month))?/i.test(last) ? (() => { const m = last.match(/^remind me to (.+) on (\d{4}-\d{2}-\d{2})( every (week|month))?/i)!; return [act("reminder", m[1], { when: m[2], repeat: m[4] ? (m[4].toLowerCase() === "week" ? "weekly" : "monthly") : null })]; })()
        : /\bintro\b/i.test(last) ? [act("ask_for_intro")]
        : /^note:/i.test(last) ? [act("add_note", last.replace(/^note:\s*/i, ""))]
        : [];
      output = { reply: `Simulated reply to: ${last}`, actions };
    } else {
      output = { reply: "Simulated agent reply.", actions: [] };
    }
    if (f === "bad_output") output = { nonsense: true };
    return { output, rawText: JSON.stringify(output), sessionId: session, model: "simulated", usage: null, usageSource: "unavailable", toolCalls: req.schemaName === "assistant_turn" ? 0 : 1, durationMs: 1 };
  }
}
