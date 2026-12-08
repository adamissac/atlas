import { describe, expect, it } from "vitest";
import { followUpQuestions, withAnswers } from "../src/domain/ask-first";

const ids = (t: string, route: "project" | "ask", hasFiles = false) => followUpQuestions(t, { route, hasFiles }).map((q) => q.id);

describe("questions before Atlas starts", () => {
  it("asks outreach what it didn't say: what they want, the topic, their experience; at most three", () => {
    expect(ids("find profs working on LLM training n draft emails", "project")).toEqual(["ask", "topic", "experience"]);
    // Said already: what they want, the paper, the résumé. What is left is asked.
    expect(ids("email 5 ml profs about a summer research position, mention their papers, use my resume", "project")).toEqual(["experience", "leave_out"]);
    expect(ids("reach out to startup founders for a short call, i built a scheduling app, attach my cv, dont mention my age", "project")).toEqual([]);
  });
  it("asks about the résumé only when nothing was said or attached", () => {
    expect(ids("email robotics companies about a summer internship, i built a robot arm", "project")).toContain("resume");
    expect(ids("email robotics companies about a summer internship, i built a robot arm", "project", true)).not.toContain("resume");
  });
  it("one email: what the thanks is for, or details a request needs, or what must be in it", () => {
    expect(ids("write a thank-you email to my ta sam@example.edu", "ask")).toEqual(["thanks_for"]);
    expect(ids("write a thank you to my ta for staying late on friday", "ask")).toEqual(["include"]);
    expect(ids("email prof cho asking for an extension", "ask")).toEqual(["details", "include"]);
    expect(ids("email prof cho asking for an extension until friday", "ask")).toEqual(["include"]);
    expect(ids("write a nice email to my TA", "ask")).toEqual(["include"]);
  });
  it("no questions when no email is written, except what rules a search result out", () => {
    for (const t of ["what did dana say?", "remind me friday to call the landlord", "remember i like short emails", "hi"]) expect(ids(t, "ask"), t).toEqual([]);
    expect(ids("summer internships in robotics", "project")).toEqual([]); // "summer" already limits it
    expect(ids("find internships in robotics", "project")).toEqual(["limits"]);
  });
  it("adds only the answers given, in words Atlas already reads", () => {
    const qs = followUpQuestions("find ml profs n draft emails", { route: "project" });
    const all = followUpQuestions("email robotics companies about an internship", { route: "project" });
    expect(withAnswers("find ml profs n draft emails", qs, { topic: "  ", experience: "my optimizer benchmark" }))
      .toBe("find ml profs n draft emails\n\nExperience of mine worth mentioning: my optimizer benchmark.");
    expect(withAnswers("x", all, { resume: "yes" })).toBe("x\n\nAttach my resume.");
    expect(withAnswers("x", all, { resume: "no" })).toBe("x\n\nDon't attach my resume.");
    expect(withAnswers("  x ", qs, {})).toBe("x");
  });
});
