import { describe, expect, it } from "vitest";
import {
  businessLine, DEFAULT_RULES, DEFAULT_SCORING_RULE_LIST, DEFAULT_WRITING_RULES, draftsPrompt, DraftsReply, factsKey, factsOf, factsPrompt, followupText, LeadExtraction, LeadReply,
  rulesText, sameRules, systemPrompt,
} from "../src";

describe("the prompt's rules", () => {
  it("the reader gets the scoring rules, the writer the writing rules and what the business is", () => {
    const rules = { scoring: rulesText(["The business: a dentist, $& co.", "Raises the score: a toothache."]), writing: rulesText(["Write like a pirate for $1."]) };
    const read = systemPrompt(rules), write = draftsPrompt(rules);
    expect(read).toContain("Business qualification rules:\n- The business: a dentist, $& co.\n- Raises the score: a toothache.");
    expect(read).not.toMatch(/pirate|followups|suggestedReply/);
    expect(write).toContain("The business: a dentist, $& co.\n\nWriting rules:\n- Write like a pirate for $1.");
    expect(write).not.toContain("toothache");
    for (const p of [read, write, systemPrompt(), draftsPrompt()]) expect(p).not.toMatch(/\{\{/);
    expect(systemPrompt()).toBe(systemPrompt(DEFAULT_RULES));
    for (const r of DEFAULT_SCORING_RULE_LIST) expect(systemPrompt()).toContain(`- ${r}`);
    for (const r of DEFAULT_WRITING_RULES) expect(draftsPrompt()).toContain(`- ${r}`);
    expect(businessLine("- Raises the score: x")).toBe("");
  });

  it("compares rule lists by text, ignoring the spaces around each rule", () => {
    expect(sameRules([" a ", "b"], ["a", "b"])).toBe(true);
    expect(sameRules(["a", "b"], ["b", "a"])).toBe(false);
    expect(sameRules(["a"], ["a", "b"])).toBe(false);
  });
});

describe("the replies", () => {
  const NOTE = "The user wants bots that book visa appointments.";
  const x = { displayName: "Sara Khan", need: NOTE, suggestedReply: "Thanks!" };
  it("uses the model's text for each day, and the built-in text when one is missing or empty", () => {
    expect(followupText(2, { ...x, followups: ["a", "b", "c"] })).toBe("b");
    expect(followupText(2, { ...x, followups: ["a", "  ", "c"] })).toMatch(/^Hi Sara, just checking in/);
    expect(followupText(1, x)).toBe("Thanks!");
  });

  it("no built-in text sends our own note about the person", () => {
    for (const n of [1, 2, 3]) for (const displayName of ["Sara Khan", null]) expect(followupText(n, { ...x, displayName, suggestedReply: "" })).not.toMatch(/user wants|visa/i);
  });

  it("greets a placeholder person by the whole name", () => {
    expect(followupText(2, { displayName: "Demo user 1" })).toMatch(/^Hi Demo user 1,/);
    expect(followupText(2, { displayName: "  " })).toMatch(/^Hi there,/);
  });

  it("the writer is told only the checked facts, and the same facts give the same key", () => {
    const f = factsOf("Sara Khan", { need: "A chatbot.", timeline: "ASAP", language: "en" });
    expect(JSON.parse(factsPrompt(f))).toEqual({ firstName: "Sara", need: "A chatbot.", timeline: "ASAP", language: "en" });
    expect(factsKey(f)).toBe(factsKey({ ...f }));
    expect(factsKey(f)).not.toBe(factsKey({ ...f, timeline: null }));
  });

  it("reading returns no replies; writing must return three, none empty; stored readings may hold them", () => {
    const base = { name: null, company: null, email: null, phone: null, need: "x", budget: null, timeline: null, urgency: "low", language: "en", score: 1, reason: "r", isSpam: false };
    expect(LeadReply.safeParse(base).success).toBe(true);
    expect(LeadReply.parse({ ...base, followups: ["a", "b", "c"], suggestedReply: "a" })).toEqual(base);
    expect(LeadExtraction.parse({ ...base, followups: ["a", "b", "c"], suggestedReply: "a" })).toMatchObject({ followups: ["a", "b", "c"] });
    expect(DraftsReply.safeParse({ messages: ["a", "b", "c"] }).success).toBe(true);
    expect(DraftsReply.safeParse({ messages: ["a", "b"] }).success).toBe(false);
    expect(DraftsReply.safeParse({ messages: ["a", " ", "c"] }).success).toBe(false);
  });
});
