// The n8n Code nodes run n8n/code/lib.js; the production edition runs packages/core. They must agree.
import { describe, expect, it } from "vitest";
import * as core from "@lr/core";
// @ts-expect-error plain JS without types, on purpose (it is inlined into n8n Code nodes)
import * as n8n from "../../n8n/code/lib.js";
import fixtures from "../../fixtures/leads.json" with { type: "json" };

import { BASE, FACT_CASES, SPAM_CASES } from "../../packages/core/test/safety-cases";

describe("n8n rules == core rules", () => {
  const names = ["Dr. Sara  Khan", "Diego Fernández", "Sarah Khan", "  ", "Ms. Priya Nair", "José-Luis O'Neil"];
  const companies = ["Bright Smile Dental, LLC", "Dental Clinic", "Café Luna", "The Rossi Realty Group", null];
  const emails = ["  Marco@Rossi-Realty.EXAMPLE ", "mailto:a@b.example", "nope", "", "x@gmail.com"];
  const phones = ["15550100101", "+1 (555) 010-0101", "(555) 010-0101", "+49 30 1234567", "12", "", "+44 20 7946 0958"];

  it("normalizers agree", () => {
    for (const n of names) expect(n8n.normName(n), n).toBe(core.normName(n));
    for (const c of companies) expect(n8n.normCompany(c), String(c)).toBe(core.normCompany(c));
    for (const e of emails) expect(n8n.normEmail(e), e).toBe(core.normEmail(e));
    for (const p of phones) expect(n8n.normPhone(p), p).toBe(core.normPhone(p));
  });

  it("similarity, tiers and prompts agree", () => {
    for (const [a, b] of [["sara khan", "sarah khan"], ["priya nair", "priya nair"], ["bright smile", "bright smile dental"], ["abc", "xyz"]] as const) {
      expect(n8n.similarity(a, b)).toBe(core.similarity(a, b));
    }
    for (const s of [0, 39, 40, 74, 75, 100]) for (const isSpam of [true, false]) expect(n8n.tierOf({ score: s, isSpam })).toBe(core.tierOf({ score: s, isSpam }));
    for (const f of fixtures.leads) expect(n8n.userPrompt(f.message), f.id).toBe(core.userPrompt(f.message));
    for (const name of ["Sara Khan", "Demo user 1", " ", null]) {
      const x = { need: "A {chatbot} \"now\".", timeline: null, language: "en" };
      expect(n8n.factsPrompt(name, x)).toBe(core.factsPrompt(core.factsOf(name, x)));
    }
    for (const n of [1, 2, 3]) for (const p of [{ displayName: "Sara Khan", suggestedReply: "Hi!" }, { displayName: "Demo user 1", followups: ["a", " ", "c"] }, { displayName: null, suggestedReply: "" }]) {
      expect(n8n.followupText(n, p)).toBe(core.followupText(n, p));
    }
  });

  it("identity and match decisions agree on the whole fixture sequence", () => {
    type C = core.ContactLike;
    const a: C[] = [], b: C[] = [];
    for (const f of fixtures.leads) {
      if (!("extraction" in f) || !f.extraction || f.extraction.isSpam) continue;
      const wa = core.identityOf(f.message, f.extraction), wb = n8n.identityOf(f.message, f.extraction);
      expect(wb, f.id).toEqual(wa);
      const ma = core.decideMatch(wa, a), mb = n8n.decideMatch(wb, b);
      expect(mb, f.id).toEqual(ma);
      expect(n8n.newContactKey(wb)).toBe(core.newContactKey(wa));
      for (const [list, m, w] of [[a, ma, wa], [b, mb, wb]] as const) {
        if (m) { const c = list.find((c) => c.id === m.contactId)!; c.emailNorm ??= w.email; c.phoneE164 ??= w.phone; c.companyNorm ??= w.company; }
        else list.push({ id: `c${list.length}`, emailNorm: w.email, phoneE164: w.phone, nameNorm: w.name, companyNorm: w.company });
      }
    }
  });

  it("the safety net agrees", () => {
    const cases = [
      ...SPAM_CASES.map((c) => ({ msg: { body: c.body, from: {} }, x: { ...BASE, isSpam: true } })),
      ...FACT_CASES.map((c) => ({ msg: { body: c.body, from: c.from ?? {} }, x: { ...BASE, ...c.x } as core.LeadExtraction })),
      ...fixtures.leads.flatMap((f) => ("extraction" in f && f.extraction ? [true, false].map((isSpam) => ({ msg: f.message, x: { ...(f.extraction as core.LeadExtraction), isSpam } })) : [])),
    ];
    for (const { msg, x } of cases) {
      expect(n8n.checkReading(msg, x), msg.body).toEqual(core.checkReading(msg, x));
      expect(n8n.unreadReading(msg)).toEqual(core.unreadReading(msg));
    }
  });
});
