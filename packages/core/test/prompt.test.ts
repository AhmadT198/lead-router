import { describe, expect, it } from "vitest";
import {
  DEFAULT_RULES, DEFAULT_SCORING_RULE_LIST, DEFAULT_WRITING_RULES, followupText, LeadExtraction, LeadReply, rulesText, sameRules, systemPrompt,
} from "../src";

describe("the prompt's rules", () => {
  it("lists both rule lists, one bullet per rule, and leaves no placeholder", () => {
    const p = systemPrompt({ scoring: rulesText(["Raises the score: a dentist."]), writing: rulesText(["Write like a pirate."]) });
    expect(p).toContain("Business qualification rules:\n- Raises the score: a dentist.");
    expect(p).toContain("Follow-up writing rules:\n- Write like a pirate.");
    expect(p).not.toMatch(/\{\{/);
    expect(systemPrompt()).toBe(systemPrompt(DEFAULT_RULES));
    for (const r of [...DEFAULT_SCORING_RULE_LIST, ...DEFAULT_WRITING_RULES]) expect(systemPrompt()).toContain(`- ${r}`);
  });

  it("compares rule lists by text, ignoring the spaces around each rule", () => {
    expect(sameRules([" a ", "b"], ["a", "b"])).toBe(true);
    expect(sameRules(["a", "b"], ["b", "a"])).toBe(false);
    expect(sameRules(["a"], ["a", "b"])).toBe(false);
  });
});

describe("follow-up drafts", () => {
  const x = { displayName: "Demo user 1", need: "A booking site.", suggestedReply: "Thanks!" };
  it("uses the model's draft for each day, and the built-in text when a draft is missing or empty", () => {
    expect(followupText(2, { ...x, followups: ["a", "b", "c"] })).toBe("b");
    expect(followupText(2, { ...x, followups: ["a", "  ", "c"] })).toMatch(/^Hi Demo, just checking in/);
    expect(followupText(1, x)).toBe("Thanks!");
  });

  it("the model must return three drafts; a stored extraction may have none", () => {
    const base = { name: null, company: null, email: null, phone: null, need: "x", budget: null, timeline: null, urgency: "low", language: "en", score: 1, reason: "r", suggestedReply: "", isSpam: false };
    expect(LeadExtraction.safeParse(base).success).toBe(true);
    expect(LeadReply.safeParse(base).success).toBe(false);
    expect(LeadReply.safeParse({ ...base, followups: ["a", "b"] }).success).toBe(false);
    expect(LeadReply.safeParse({ ...base, followups: ["a", "b", "c"] }).success).toBe(true);
  });
});
