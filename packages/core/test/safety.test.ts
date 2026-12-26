// The safety net: an AI answer may never lose a person or invent a fact about them (src/safety.ts).
import { describe, expect, it } from "vitest";
import fixtures from "../../../fixtures/leads.json" with { type: "json" };
import samples from "../../../fixtures/demo-samples.json" with { type: "json" };
import { checkReading, looksLikeSpam, unreadReading, LeadExtraction, type InboundMessage } from "../src";
import { BASE, FACT_CASES, SPAM_CASES } from "./safety-cases";

describe("spam needs proof in the message, not just the AI's word", () => {
  it.each(SPAM_CASES)("$spam: $body", ({ body, spam }) => {
    expect(looksLikeSpam(body)).toBe(spam);
    const { reading, review } = checkReading({ body, from: {} }, { ...BASE, isSpam: true });
    expect(reading.isSpam).toBe(spam);
    expect(review.map((r) => r.kind)).toEqual(spam ? [] : ["not-spam"]);
  });
  it("an AI that calls everything spam loses none of the sample customers", () => {
    for (const f of [...fixtures.leads, ...samples.leads]) {
      if (!("extraction" in f) || !f.extraction) continue;
      const { reading } = checkReading(f.message as InboundMessage, { ...(f.extraction as LeadExtraction), isSpam: true });
      expect(reading.isSpam, f.id).toBe(f.extraction.isSpam);
    }
  });
});

describe("facts must be in the message", () => {
  it.each(FACT_CASES)("$what", ({ body, from, x, kinds }) => {
    const { reading, review } = checkReading({ body, from: from ?? {} }, { ...BASE, ...x } as LeadExtraction);
    expect(review.map((r) => r.kind)).toEqual(kinds);
    if (kinds.includes("contact")) for (const k of Object.keys(x)) expect(reading[k as "email"]).toBeNull(); // and it isn't used
  });
  it("right answers get no notes (every fixture)", () => {
    for (const f of [...fixtures.leads, ...samples.leads]) if ("extraction" in f && f.extraction) expect(checkReading(f.message as InboundMessage, f.extraction as LeadExtraction).review, f.id).toEqual([]);
  });
});

it("no answer at all still makes a valid lead, marked unread", () => {
  const { reading, review } = unreadReading({ from: {}, body: "Hi ".repeat(400) });
  expect(LeadExtraction.safeParse(reading).success).toBe(true);
  expect(reading.isSpam).toBe(false);
  expect(review.map((r) => r.kind)).toEqual(["unread"]);
});
