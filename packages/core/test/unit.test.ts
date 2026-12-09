import { describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { normalizeEmail, normalizeName, normalizeOrg, isValidEmail } from "../src/domain/normalize";
import { assertTransition, canTransition, DraftTransitions, OutboxTransitions, ProjectTransitions } from "../src/domain/state";
import { contentHash, validateDraftContent, parseLengthRange } from "../src/domain/drafts";
import { classifyMessage, stripQuoted } from "../src/email/classify";
import { buildMime } from "../src/email/mime";
import { emailOnPageFor, fetchPublicPage, isPrivateAddress, pageContainsEmail } from "../src/research/verify";
import { createServer } from "node:http";
import { toCsv } from "../src/domain/tracker";
import { parseResumeText } from "../src/domain/profile";
import { estimateCost } from "../src/ai/openai";
import { decrypt, encrypt, redact } from "../src/security/crypto";
import { detectMime } from "../src/domain/documents";
import { parseJsonOutput, CandidateZ } from "../src/ai/schemas";
import { parseGmailMessage } from "../src/email/gmail";
import { makePdf } from "./helpers";

describe("normalization", () => {
  it("normalizes emails for duplicate detection", () => {
    expect(normalizeEmail("  Prof. X <Jane.Doe@MIT.EDU> ")).toBe("jane.doe@mit.edu");
    expect(normalizeEmail("j.o.h.n+atlas@googlemail.com")).toBe("john@gmail.com");
    expect(normalizeEmail("john+lab@cs.stanford.edu")).toBe("john+lab@cs.stanford.edu"); // institutional +tags kept
    expect(normalizeEmail("mailto:A@B.org")).toBe("a@b.org");
    expect(isValidEmail("a@b.co")).toBe(true);
    expect(isValidEmail("not an email")).toBe(false);
  });
  it("normalizes names and organizations", () => {
    expect(normalizeName("Prof. José  Núñez, PhD")).toBe("jose nunez");
    expect(normalizeName("Dr. Jane Doe")).toBe(normalizeName("jane doe"));
    expect(normalizeOrg("MIT")).toBe(normalizeOrg("Massachusetts Institute of Technology"));
    expect(normalizeOrg("Georgia Tech")).toBe("georgia institute of technology");
  });
});

describe("state machines", () => {
  it("enforces transitions", () => {
    expect(canTransition(DraftTransitions, "pending_approval", "approved")).toBe(true);
    expect(canTransition(DraftTransitions, "sent", "pending_approval")).toBe(false);
    expect(canTransition(OutboxTransitions, "succeeded", "in_progress")).toBe(false);
    expect(() => assertTransition("project", ProjectTransitions, "archived", "completed")).toThrow(/Invalid project transition/);
  });
});

describe("draft validation", () => {
  const base = {
    to: "jane@mit.edu", subject: "Research inquiry", verifiedEmails: ["jane@mit.edu"], requiredAttachmentCount: 1, attachedCount: 1,
    attachmentProblems: [], referenceTitles: ["Adaptive Methods for Large Models"], targetLength: "50-200 words", kind: "initial" as const,
    body: "Dear Professor Doe,\n\n" + "I read about Adaptive Methods for Large Models and found the stability analysis interesting. ".repeat(4) + "\n\nThank you,",
  };
  it("passes a well-formed draft", () => {
    const v = validateDraftContent(base);
    expect(v.passed).toBe(true);
  });
  it("accepts a paper referred to by its short name (bug found in the live test)", () => {
    const about = (senderFacts?: string[]) => validateDraftContent({ ...base, senderFacts }).checks.find((c) => c.name === "About you")?.status;
    expect(about(["Benchmarked optimizers"])).toBe("pass");
    expect(about([])).toBe("warn"); // an email that says nothing about the sender is flagged, not blocked
    expect(about(undefined)).toBeUndefined();
    const ref = (title: string, body: string) => validateDraftContent({ ...base, referenceTitles: [title], body }).checks.find((c) => c.name === "Research reference")?.status;
    const body = "Dear Professor Doe,\n\n" + "In GraspFlow, I was interested in how touch feedback adjusts a grasping policy. ".repeat(4);
    expect(ref("GraspFlow: Learning Touch-Guided Grasp Corrections for Visual Policies", body)).toBe("pass");
    expect(ref("Some Other Paper: About Something", body)).toBe("warn");
    expect(ref("RL: A Survey", body)).toBe("warn"); // too-short short names don't count
  });
  it("fails unverified recipients, placeholders, and missing attachments", () => {
    expect(validateDraftContent({ ...base, to: "guess@mit.edu" }).passed).toBe(false);
    expect(validateDraftContent({ ...base, body: base.body + " [Professor Name]" }).passed).toBe(false);
    expect(validateDraftContent({ ...base, attachedCount: 0 }).passed).toBe(false);
    expect(validateDraftContent({ ...base, attachmentProblems: ["resume.pdf: checksum mismatch"] }).passed).toBe(false);
  });
  it("fails on duplicate blockers for initial outreach", () => {
    const dup = { allowed: false, blockers: ["Already emailed"], warnings: [], coverage: [], existingRelationship: true, unavailable: [] };
    expect(validateDraftContent({ ...base, duplicate: dup }).passed).toBe(false);
  });
  it("warns about flattery and overclaiming", () => {
    const v = validateDraftContent({ ...base, body: base.body + " Your groundbreaking work... I have read your entire paper." });
    expect(v.checks.find((c) => c.name === "Tone")?.status).toBe("warn");
    expect(v.checks.find((c) => c.name === "Claims")?.status).toBe("warn");
  });
  it("hash changes with content and attachments", () => {
    const a = contentHash({ to: "a@b.edu", subject: "s", body: "b", attachmentShas: ["1"] });
    expect(contentHash({ to: "A@B.edu", subject: "s", body: "b", attachmentShas: ["1"] })).toBe(a);
    expect(contentHash({ to: "a@b.edu", subject: "s", body: "b.", attachmentShas: ["1"] })).not.toBe(a);
    expect(contentHash({ to: "a@b.edu", subject: "s", body: "b", attachmentShas: ["2"] })).not.toBe(a);
    expect(parseLengthRange("150-220 words")).toEqual([150, 220]);
  });
});

describe("reply classification", () => {
  const c = (subject: string, body: string, from = "prof@mit.edu") => classifyMessage({ from, subject, body });
  it("classifies common replies", () => {
    expect(c("Re: inquiry", "Happy to chat! Can we schedule a call next week?")).toBe("meeting_invitation");
    expect(c("Re: inquiry", "Unfortunately I do not have any open positions this year.")).toBe("no_positions");
    expect(c("Re: inquiry", "Could you send me your CV and transcript?")).toBe("request_for_resume");
    expect(c("Automatic reply: inquiry", "I am out of the office")).toBe("automatic_response");
    expect(c("Delivery Status Notification (Failure)", "Address not found", "mailer-daemon@googlemail.com")).toBe("delivery_failure");
    expect(c("Re: inquiry", "Please remove me from your list.")).toBe("unsubscribe");
    expect(c("Re: inquiry", "Thanks for reaching out, this sounds great.")).toBe("positive_response");
    expect(c("Re: inquiry", "Unfortunately I can't take students.")).toBe("rejection");
  });
  it("a meeting called off; one moved to another time is still a yes", () => {
    expect(c("Re: our call", "So sorry, I need to cancel our call tomorrow. Things got busy.")).toBe("meeting_cancelled");
    expect(c("Re: interview", "Unfortunately we have to cancel the interview.")).toBe("meeting_cancelled");
    expect(c("Re: chat", "I won't be able to make our meeting on Friday, apologies.")).toBe("meeting_cancelled");
    expect(c("Re: chat", "I need to cancel our call tomorrow, could we reschedule for next week?")).toBe("meeting_invitation");
    expect(c("Re: chat", "Can't make it Tuesday, can we do Thursday instead?")).toBe("meeting_invitation");
    expect(c("Re: inquiry", "Happy to chat! Can we schedule a call next week?")).toBe("meeting_invitation");
  });
  it("ignores quoted text", () => {
    expect(stripQuoted("Sounds good!\n\nOn Mon, Jan 1, 2026 at 9:00 AM Someone wrote:\n> unfortunately")).not.toContain("unfortunately");
  });
});

describe("MIME and Gmail parsing", () => {
  it("builds multipart messages with real attachment bytes", () => {
    const pdf = makePdf(["Resume"]);
    const raw = buildMime({ from: "me@x.com", fromName: "Zoë Q", to: "p@mit.edu", subject: "Hello — research", bodyText: "Hi\nthere", rfcMessageId: "<atlas.1@atlas.local>", attachments: [{ filename: "resume.pdf", mimeType: "application/pdf", data: pdf }] });
    expect(raw).toContain("Message-ID: <atlas.1@atlas.local>");
    expect(raw).toContain('Content-Disposition: attachment; filename="resume.pdf"');
    expect(raw).toContain("=?UTF-8?B?");
    const b64 = raw.split('filename="resume.pdf"')[1].split("\r\n\r\n")[1].split("\r\n--")[0].replace(/\r\n/g, "");
    expect(Buffer.from(b64, "base64").equals(pdf)).toBe(true);
    expect(() => buildMime({ from: "a@b.c", to: "x@y.z\r\nBcc: evil@x.com", subject: "s", bodyText: "b", rfcMessageId: "<1@a>", attachments: [] })).toThrow();
  });
  it("parses Gmail API messages", () => {
    const m = parseGmailMessage({ id: "m1", threadId: "t1", labelIds: ["INBOX", "UNREAD"], internalDate: "1700000000000", payload: { mimeType: "multipart/mixed", headers: [{ name: "From", value: '"Jane Doe" <jane@mit.edu>' }, { name: "To", value: "me@x.com, other@y.com" }, { name: "Subject", value: "Re: hi" }, { name: "Message-ID", value: "<abc@mit.edu>" }, { name: "In-Reply-To", value: "<atlas.1@atlas.local>" }], parts: [{ mimeType: "text/plain", body: { data: Buffer.from("Hello!").toString("base64url") } }, { mimeType: "application/pdf", filename: "x.pdf", body: { attachmentId: "a1", size: 10 } }] } });
    expect(m.from).toBe("jane@mit.edu");
    expect(m.fromName).toBe("Jane Doe");
    expect(m.to).toEqual(["me@x.com", "other@y.com"]);
    expect(m.bodyText).toBe("Hello!");
    expect(m.inReplyTo).toBe("<atlas.1@atlas.local>");
    expect(m.replyTo).toBeUndefined();
    const withReplyTo = parseGmailMessage({ id: "m2", threadId: "t1", payload: { mimeType: "text/plain", headers: [{ name: "From", value: "jane@mit.edu" }, { name: "Reply-To", value: '"Lab Admin" <admin@mit.edu>' }], body: { data: Buffer.from("x").toString("base64url") } } });
    expect(withReplyTo.replyTo).toBe("admin@mit.edu");
    expect(m.attachments).toHaveLength(1);
    expect(m.isUnread).toBe(true);
  });
});

describe("source verification", () => {
  it("finds plain and obfuscated emails", () => {
    expect(pageContainsEmail("<a href='mailto:jdoe@cs.mit.edu'>email</a>", "jdoe@cs.mit.edu")).toBe(true);
    expect(pageContainsEmail("jdoe [at] cs [dot] mit [dot] edu", "jdoe@cs.mit.edu")).toBe(true);
    expect(emailOnPageFor("<a href='mailto:Jane.Doe@cs.mit.edu'>mail</a> webmaster@mit.edu", "Jane Doe")).toBe("jane.doe@cs.mit.edu");
    expect(emailOnPageFor("jdoe [at] cs [dot] mit [dot] edu", "Jane Doe")).toBe("jdoe@cs.mit.edu");
    expect(emailOnPageFor("doe@mit.edu and jane@other.edu", "Jane Doe")).toBeNull(); // two candidates: no guess
    expect(emailOnPageFor("webmaster@mit.edu", "Jane Doe")).toBeNull();
    expect(pageContainsEmail("jdoe&#64;cs.mit.edu", "jdoe@cs.mit.edu")).toBe(true);
    expect(pageContainsEmail("contact: someone@cs.mit.edu", "jdoe@cs.mit.edu")).toBe(false);
  });
});

describe("misc", () => {
  it("CSV export prevents formula injection", () => {
    const csv = toCsv([{ contact_name: "=HYPERLINK(\"x\")", notes: 'a "quote", comma' }]);
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
    expect(csv).toContain('"a ""quote"", comma"');
  });
  it("parses résumé text without inventing facts", () => {
    const facts = parseResumeText("Jane Doe\njane@gatech.edu | github.com/janedoe\nEDUCATION\nGeorgia Institute of Technology\nB.S. Computer Science, 2028\nSKILLS\nPython, PyTorch\nEXPERIENCE\nResearch Assistant, Lab X\n- Built a benchmark");
    expect(facts.find((f) => f.label === "Name")?.value).toBe("Jane Doe");
    expect(facts.some((f) => f.section === "education" && f.value.includes("Georgia Institute of Technology"))).toBe(true);
    expect(facts.some((f) => f.section === "skills" && f.value.includes("PyTorch"))).toBe(true);
    expect(facts.some((f) => f.section === "links" && f.value.includes("github.com/janedoe"))).toBe(true);
    const text = facts.map((f) => f.value).join(" ");
    expect(text).not.toMatch(/stanford|mit/i);
  });
  it("estimates cost only for known models", () => {
    expect(estimateCost("gpt-5-mini-2025-08-07", { input_tokens: 1_000_000, output_tokens: 0, cached_tokens: 0 }, 0)).toBeCloseTo(0.25);
    expect(estimateCost("unknown-model", { input_tokens: 1, output_tokens: 1, cached_tokens: 0 }, 0)).toBeNull();
  });
  it("encrypts secrets with authentication and redacts logs", () => {
    const key = randomBytes(32);
    const c = encrypt("refresh-token-123", key);
    expect(c).not.toContain("refresh-token");
    expect(decrypt(c, key)).toBe("refresh-token-123");
    expect(() => decrypt(c.slice(0, -4) + "AAAA", key)).toThrow();
    expect(redact("Authorization: Bearer ya29.abcdef sk-proj-1234567890abcdef")).not.toMatch(/abcdef/);
  });
  it("rejects files whose content does not match the extension", () => {
    expect(detectMime("resume.pdf", makePdf(["x"]))).toBe("application/pdf");
    expect(() => detectMime("resume.pdf", Buffer.from("MZ\x90\x00 not a pdf"))).toThrow();
    expect(() => detectMime("tool.exe", Buffer.from("MZ"))).toThrow(/Unsupported/);
  });
  it("parses structured output and rejects unsourced candidates", () => {
    expect(parseJsonOutput('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(CandidateZ.safeParse({ full_name: "X Y", organization: "O", department: null, role: null, profile_url: "not a url", email: null, email_source_url: null, research_interests: [], publications: [], claims: [], relevance_score: 50, alignment_rationale: "", eligibility_notes: null, remote_notes: null, opportunity_type: "speculative" }).success).toBe(false);
    // Found live: Codex returned one claim with a bad link and the whole person was discarded.
    const good = { full_name: "X Y", organization: "O", department: null, role: null, profile_url: "https://o.edu/xy", email: null, email_source_url: null, research_interests: [], relevance_score: 50, alignment_rationale: "", eligibility_notes: null, remote_notes: null, opportunity_type: "speculative" };
    const claim = { claim: "c", source_url: "https://o.edu/xy", source_title: null, evidence: "e", confidence: 0.9 };
    const paper = { title: "T", url: "https://arxiv.org/abs/1", year: 2025, venue: null, summary: "s" };
    const mixed = CandidateZ.parse({ ...good, claims: [claim, { ...claim, source_url: "Lab website" }], publications: [paper, { ...paper, url: "" }] });
    expect(mixed.claims).toHaveLength(1);
    expect(mixed.publications).toHaveLength(1);
  });
});

describe("SSRF protection", () => {
  it("classifies private, reserved and mapped addresses", () => {
    for (const ip of ["10.0.0.1", "127.0.0.1", "169.254.169.254", "172.16.0.1", "192.168.1.1", "100.64.0.1", "0.0.0.0", "::1", "::ffff:127.0.0.1", "fd00::1", "fe80::1", "224.0.0.1"]) expect(isPrivateAddress(ip), ip).toBe(true);
    for (const ip of ["8.8.8.8", "140.82.112.3", "2606:4700::1111", "172.32.0.1"]) expect(isPrivateAddress(ip), ip).toBe(false);
  });
  it("refuses localhost and private hosts directly", async () => {
    expect((await fetchPublicPage("http://127.0.0.1:1/")).error).toMatch(/private/);
    expect((await fetchPublicPage("http://localhost/")).error).toMatch(/private/);
    expect((await fetchPublicPage("file:///etc/passwd")).error).toMatch(/protocol/);
  });
  it("refuses a loopback server before following its redirect (per-hop check runs before every request)", async () => {
    // Redirect targets are checked by the same assertPublicHost call on every hop; a local test server is loopback, so it is refused first.
    const srv = createServer((_, res) => { res.writeHead(302, { Location: "http://169.254.169.254/latest/meta-data/" }); res.end(); });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    try {
      const port = (srv.address() as { port: number }).port;
      // the first hop is itself loopback and therefore refused before any request is made
      expect((await fetchPublicPage(`http://127.0.0.1:${port}/`)).error).toMatch(/private/);
    } finally { srv.close(); }
  });
});

describe("F15 Codex runs with a minimal environment and no local tools", () => {
  it("withholds Atlas secrets and API keys from the Codex process", async () => {
    const { codexEnv, CODEX_LOCKDOWN } = await import("../src/ai/codex");
    const env = codexEnv({ HOME: "/home/u", PATH: "/bin", DATABASE_URL: "postgres://x", ATLAS_ENCRYPTION_KEY: "k", GOOGLE_CLIENT_SECRET: "s", OPENAI_API_KEY: "sk-x", CODEX_API_KEY: "sk-y", HTTPS_PROXY: "http://p" });
    expect(env).toEqual({ HOME: "/home/u", PATH: "/bin", HTTPS_PROXY: "http://p" });
    expect(CODEX_LOCKDOWN.features.shell_tool).toBe(false);
    expect(CODEX_LOCKDOWN.mcp_servers).toEqual({});
  });
});

describe("Google token client auth", () => {
  it("uses RFC 6749 Basic auth with form-encoded id and secret", async () => {
    const { basicClientAuth } = await import("../src/email/gmail");
    const h = basicClientAuth("id 1.apps.googleusercontent.com", "s/e:c+r");
    const decoded = Buffer.from(h.replace(/^Basic /, ""), "base64").toString();
    expect(decoded).toBe("id+1.apps.googleusercontent.com:s%2Fe%3Ac%2Br");
  });
});

describe("Codex CLI sign-in on a machine with its own MCP servers", () => {
  it("switches off every server named in the user's config, and nothing when there is no config", async () => {
    const { mkdtempSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { userMcpServersOff } = await import("../src/ai/codex");
    const home = mkdtempSync(join(tmpdir(), "codex-home-"));
    expect(userMcpServersOff(home)).toEqual({});
    writeFileSync(join(home, "config.toml"), 'model = "x"\n[mcp_servers.node_repl]\ncommand = "node"\n[mcp_servers.node_repl.env]\nA = "1"\n[mcp_servers.computer-use]\ncommand = "cu"\n[mcp_servers."quoted_one"]\ncommand = "q"\n[features]\nx = true\n');
    expect(userMcpServersOff(home)).toEqual({ node_repl: { enabled: false }, "computer-use": { enabled: false }, quoted_one: { enabled: false } });
  });
});

describe("what an email is for, and how it ends", () => {
  it("guesses the purpose from the user's own words", async () => {
    const { guessPurpose } = await import("../src/domain/prompt");
    expect(guessPurpose("find profs doing AI for education n ask about undergrad research")).toBe("research_position");
    expect(guessPurpose("email labs, i want to get involved in research")).toBe("research_position");
    expect(guessPurpose("i just want to ask them a question about their paper")).toBe("discussion");
    expect(guessPurpose("reach out to recruiters about summer internships")).toBe("job");
    expect(guessPurpose("coffee chats with alumni for career advice")).toBe("networking");
    expect(guessPurpose("email people")).toBe("");
  });
  it("the guide changes the ask with the purpose, and never forces a paragraph order", async () => {
    const { emailGuide } = await import("../src/domain/prompt");
    const position = emailGuide({ purpose: "research_position" });
    expect(position).toMatch(/learn and contribute/);
    expect(position).toMatch(/advice on how to prepare/);
    expect(position).toMatch(/discuss one concrete detail/); // the paper focus stays
    const talk = emailGuide({ purpose: "discussion" });
    expect(talk).toMatch(/Do not ask for a position/);
    expect(talk).not.toMatch(/learn and contribute/);
    for (const g of [position, talk, emailGuide()]) {
      expect(g).not.toMatch(/No sentence that could be sent unchanged/);
      expect(g).not.toMatch(/open with one specific thing/i);
      expect(g).toMatch(/Never say or imply the user read a whole paper/);
    }
    const reply = emailGuide({ kind: "reply" });
    expect(reply).toMatch(/Do not bring in papers/);
    expect(reply).not.toMatch(/FIRST EMAIL/);
    expect(emailGuide({ kind: "follow_up" })).toMatch(/never repeat it/);
  });
  it("B01 reads how the user knows them and a softer ask, from their own words", async () => {
    const { guessRelationship, guessSoftAsk } = await import("../src/domain/prompt");
    expect(guessRelationship("email the profs my TA referred me to")).toBe("referred");
    expect(guessRelationship("follow up with people I met at the career fair")).toBe("met_before");
    expect(guessRelationship("email my old professors about recommendation letters")).toBe("existing");
    expect(guessRelationship("find profs like my advisor who work on robots")).toBe(""); // mentioned, not written to
    expect(guessRelationship("email profs about robots")).toBe("");
    expect(guessSoftAsk("email robotics profs about research, if there's no opening ask for advice on how to prepare")).toBe("advice on how to prepare");
    expect(guessSoftAsk("if they have no positions, ask if I could sit in on a lab meeting")).toBe("I could sit in on a lab meeting");
    expect(guessSoftAsk("email robotics profs about research")).toBe("");
  });
  it("B01 the owner's settings for these emails reach the writer, and nothing shows when none are set", async () => {
    const { emailGuide } = await import("../src/domain/prompt");
    const g = emailGuide({ purpose: "research_position", brief: { audience: "robotics professors", relationship: "first_contact", desired_result: "a short call", soft_ask: "advice on how to prepare" } });
    expect(g).toMatch(/THESE EMAILS/);
    expect(g).toMatch(/Writing to: robotics professors/);
    expect(g).toMatch(/say who the user is early/);
    expect(g).toMatch(/What the user hopes for: a short call/);
    expect(g).toMatch(/softer ask in one sentence: advice on how to prepare/);
    expect(g).toMatch(/follow the request/); // what the user asks now wins over saved settings
    expect(emailGuide({ purpose: "research_position" })).not.toMatch(/THESE EMAILS/);
    expect(emailGuide({ purpose: "research_position", brief: { audience: "", relationship: "", soft_ask: "" } })).not.toMatch(/THESE EMAILS/);
    expect(emailGuide({ kind: "reply", brief: { audience: "robotics professors" } })).not.toMatch(/THESE EMAILS/); // first emails only
  });
  it("the signature comes once, from one place, with a sign-off", async () => {
    const { resolveSignature, signOff } = await import("../src/domain/prompt");
    const body = "Dear Professor Lee,\n\nA question about your paper.\n\nThank you so much for your time!";
    expect(resolveSignature({ email_config: {} }, { full_name: "Sam Rivera" })).toBe("Sam Rivera");
    expect(resolveSignature({ email_config: { signature: "Sam\nExample State" } }, { full_name: "Sam Rivera", signature: "Other" })).toBe("Sam\nExample State");
    expect(signOff(body, "Sam Rivera")).toBe(`${body}\n\nBest regards,\nSam Rivera`);
    // A writer that added its own sign-off and name, or a rewrite of an already signed email: still exactly one.
    expect(signOff(`${body}\n\nBest regards,\nSam Rivera`, "Sam Rivera")).toBe(`${body}\n\nBest regards,\nSam Rivera`);
    expect(signOff(`${body}\n\nBest,\nSam Rivera`, "Sam Rivera")).toBe(`${body}\n\nBest regards,\nSam Rivera`);
    expect(signOff(`${body}\n\nWarm regards,\nSam Rivera\nExample State`, "Warm regards,\nSam Rivera\nExample State")).toBe(`${body}\n\nWarm regards,\nSam Rivera\nExample State`);
    expect(signOff("Sounds great, see you Thursday.", "Sam Rivera", { kind: "reply" })).toBe("Sounds great, see you Thursday.\n\nBest,\nSam Rivera");
    expect(signOff(body, "")).toBe(body); // no name known: the body as written
    expect(signOff(body, "Sam Rivera").match(/Sam Rivera/g)).toHaveLength(1);
  });
});

describe("the email rubric catches structural mistakes", async () => {
  const { checkEmail } = await import("../src/domain/email-rubric");
  const s: import("../src/domain/email-rubric").EmailScenario = {
    id: "t", kind: "initial", purpose: "research_position", ask: "email her about undergrad research",
    recipient: { name: "Dr. Example" }, paper: { title: "Hints Within Tutoring Systems", summary: "Compares 3 hint schedules." },
    facts: ["Ran 12 user-study sessions"], never: ["GPA"], signature: "Jordan Lee", words: [40, 200],
  };
  const good = `Dear Dr. Example,\n\nI read “Hints Within Tutoring Systems” and wondered how the 3 hint schedules behave for students who rarely ask for help. Does the on-demand schedule still help them?\n\nI ran 12 user-study sessions in an HCI lab and would love to contribute to undergraduate research in your group. If there is no opening, any advice on how to get involved would mean a lot.\n\nThank you so much for your time!\n\nBest regards,\nJordan Lee`;
  const failing = (e: string, sc = s) => checkEmail({ subject: "Question", body: e }, sc).filter((c) => !c.pass).map((c) => c.name);
  it("a good email passes every check", () => expect(failing(good)).toEqual([]));
  it("two signatures, invented numbers and a forbidden fact are caught", () => {
    expect(failing(`${good}\n\nJordan Lee`)).toContain("Signature once, at the end");
    expect(failing(good.replace("12 user-study", "40 user-study"))).toContain("No invented numbers");
    expect(failing(good.replace("Thank you", "My GPA is high. Thank you"))).toContain("Leaves out what they said not to mention");
  });
  it("a conversation about a paper must not ask for a position", () => {
    expect(failing(good, { ...s, purpose: "discussion" })).toContain("No job/position ask");
  });
  it("a thank-you without a paper must not drag one in", () => {
    const r: typeof s = { ...s, kind: "reply", purpose: "", paper: undefined, words: [5, 80] };
    expect(failing("Thanks so much for the call today, and for taking time to talk about your paper.\n\nBest,\nJordan Lee", r)).toContain("No paper forced in");
  });
});

describe("leaving things out, said in passing", async () => {
  const { exclusionsIn, exclusionHits } = await import("../src/domain/quality");
  it("finds what a one-off request says not to mention", () => {
    expect(exclusionsIn("make it nicer n keep the question, add that im happy to read papers, dont mention my GPA")).toEqual(["my GPA"]);
    expect(exclusionsIn("shorter. don't bring up the internship and make it warmer")).toEqual(["the internship"]);
    expect(exclusionsIn("make it warmer")).toEqual([]);
  });
  it("and the rewrite is checked against it", () => {
    expect(exclusionHits("I have a 3.9 GPA and love research.", exclusionsIn("dont mention my GPA"))).toEqual(["my GPA"]);
  });
});
