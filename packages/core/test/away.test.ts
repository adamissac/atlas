import { describe, expect, it } from "vitest";
import { awayUntil } from "../src/email/away";

const at = new Date("2026-12-08T10:00:00Z");
const day = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null;

describe("B16 reading an out-of-office return date", () => {
  it.each([
    ["I am out of the office until December 15th with limited access to email.", "2026-12-15"],
    ["I'm away until Monday, January 5. I will reply when I'm back.", "2027-01-05"],
    ["I will be back in the office on 12 January 2027.", "2027-01-12"],
    ["Thank you for your email. I am travelling and returning on Jan 3.", "2027-01-03"],
    ["Out of office through 12/20.", "2026-12-20"],
    ["I am on leave till the 2nd of February.", "2027-02-02"],
  ])("%s", (text, expected) => {
    expect(day(awayUntil(text, at))).toBe(expected);
  });

  it.each([
    "I am out of the office with limited access to email.",
    "My paper from December 15 is attached.", // a date with no away cue
    "I am away until further notice.",
    "Back on February 31.",
    "Out of office until June 20, 2026.", // already past
  ])("no date: %s", (text) => {
    expect(awayUntil(text, at)).toBeNull();
  });
});
