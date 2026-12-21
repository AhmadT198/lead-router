import { describe, expect, it } from "vitest";
import { hotLeadText } from "@lr/adapters";

const base = { leadId: "l1", contactKey: "k1", name: "Demo user 1", company: "Demo Bike Shop", score: 82, channel: "email" as const };

describe("Slack hot-lead text", () => {
  it("ends the need with a full stop before the budget", () => {
    expect(hotLeadText({ ...base, need: "A new website for the bike shop", budget: "4000 EUR" }))
      .toBe("Hot lead · 82: Demo user 1 (Demo Bike Shop) – A new website for the bike shop. Budget 4000 EUR.");
  });
  it("keeps a need's own question mark", () => {
    expect(hotLeadText({ ...base, need: "Can it take PayPal?", budget: "6500 EUR" })).toMatch(/PayPal\? Budget 6500 EUR\.$/);
  });
  it("adds nothing when there is no budget", () => {
    expect(hotLeadText({ ...base, need: "A booking chatbot", budget: null })).toMatch(/– A booking chatbot$/);
  });
});
