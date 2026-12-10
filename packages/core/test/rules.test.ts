import { describe, expect, it } from "vitest";
import { decideMatch, dedupeLockKey, identityOf, newContactKey, type ContactLike } from "../src/dedupe";
import { normCompany, normEmail, normName, normPhone } from "../src/normalize";
import { LeadExtraction } from "../src/schema";
import { similarity } from "../src/similarity";
import { tierOf } from "../src/tier";
import fixtures from "../../../fixtures/leads.json" with { type: "json" };

describe("normalizers", () => {
  it("normalizes emails and rejects junk", () => {
    expect(normEmail("  Marco@Rossi-Realty.EXAMPLE ")).toBe("marco@rossi-realty.example");
    expect(normEmail("mailto:a@b.example")).toBe("a@b.example");
    expect(normEmail("not an email")).toBeNull();
    expect(normEmail("")).toBeNull();
  });
  it("puts phones in E.164, including WhatsApp's bare digits", () => {
    expect(normPhone("15550100101")).toBe("+15550100101");
    expect(normPhone("+1 (555) 010-0101")).toBe("+15550100101");
    expect(normPhone("(555) 010-0101")).toBe("+15550100101"); // national, default region US
    expect(normPhone("+49 30 1234567")).toBe("+49301234567");
    expect(normPhone("12")).toBeNull();
    expect(normPhone(undefined)).toBeNull();
  });
  it("drops titles, accents and punctuation from names", () => {
    expect(normName("Dr. Sara  Khan")).toBe("sara khan");
    expect(normName("Diego Fernández")).toBe("diego fernandez");
    expect(normName("  ")).toBeNull();
  });
  it("keeps the distinctive part of a company name", () => {
    expect(normCompany("Bright Smile Dental, LLC")).toBe("bright smile");
    expect(normCompany("Dental Clinic")).toBe("dental clinic"); // nothing distinctive left: keep it all
  });
});

describe("similarity (pg_trgm semantics)", () => {
  it("matches pg_trgm on known values", () => {
    // SELECT similarity('sara khan','sarah khan') -> 0.75 in Postgres 16/17
    expect(similarity("sara khan", "sarah khan")).toBeCloseTo(0.75, 5);
    expect(similarity("word", "word")).toBe(1);
    expect(similarity("abc", "xyz")).toBe(0);
  });
});

describe("tier", () => {
  it("is decided by thresholds, spam first", () => {
    expect(tierOf({ score: 99, isSpam: true })).toBe("spam");
    expect(tierOf({ score: 75, isSpam: false })).toBe("hot");
    expect(tierOf({ score: 74, isSpam: false })).toBe("warm");
    expect(tierOf({ score: 40, isSpam: false })).toBe("warm");
    expect(tierOf({ score: 39, isSpam: false })).toBe("cold");
  });
});

describe("matching", () => {
  const sara: ContactLike = { id: "c1", emailNorm: "sarah@brightsmile-dental.example", phoneE164: "+15550100101", nameNorm: "sara khan", companyNorm: "bright smile" };
  const who = (o: Partial<ReturnType<typeof identityOf>>) => ({ email: null, phone: null, name: null, company: null, displayName: null, displayCompany: null, ...o });

  it("never merges on a similar name alone", () => {
    expect(decideMatch(who({ name: "sarah khan" }), [sara])).toBeNull();
  });
  it("merges a similar name at the same company", () => {
    expect(decideMatch(who({ name: "sarah khan", company: "bright smile" }), [sara])).toMatchObject({ contactId: "c1", by: "fuzzy" });
  });
  it("does not fuzzy-merge someone whose email and phone both differ", () => {
    expect(decideMatch(who({ name: "sara khan", company: "bright smile", email: "x@other.example", phone: "+15550109999" }), [sara])).toBeNull();
  });
  it("prefers exact email, then phone", () => {
    expect(decideMatch(who({ email: "sarah@brightsmile-dental.example" }), [sara])).toEqual({ contactId: "c1", by: "email" });
    expect(decideMatch(who({ phone: "+15550100101" }), [sara])).toEqual({ contactId: "c1", by: "phone" });
  });
  it("locks dedupe per tenant and sandbox, so demo visitors never wait on each other", () => {
    expect(dedupeLockKey("t1", "")).toBe("lr:lock:t1:-:dedupe");
    expect(dedupeLockKey("t1", "s1")).not.toBe(dedupeLockKey("t1", "s2"));
  });
});

describe("fixtures agree with the rules", () => {
  type Fx = (typeof fixtures.leads)[number];
  it("every extraction is valid model output", () => {
    for (const f of fixtures.leads as Fx[]) {
      if ("extraction" in f && f.extraction) expect(() => LeadExtraction.parse(f.extraction), f.id).not.toThrow();
    }
  });

  it("replaying the 20 messages in memory gives exactly the expected contacts, merges, tiers and totals", () => {
    const seen = new Set<string>();
    const contacts: (ContactLike & { key: string })[] = [];
    let duplicates = 0, spam = 0, hot = 0;
    for (const f of fixtures.leads as Fx[]) {
      const m = f.message;
      const id = `${m.channel}:${m.externalId}`;
      if (seen.has(id)) { expect(f.expect.duplicate, f.id).toBe(true); duplicates++; continue; }
      seen.add(id);
      expect(f.expect.duplicate, f.id).toBe(false);
      const x = LeadExtraction.parse((f as { extraction: unknown }).extraction);
      const tier = tierOf(x);
      expect(tier, f.id).toBe(f.expect.tier);
      if (tier === "spam") { spam++; continue; }
      if (tier === "hot") hot++;
      const w = identityOf(m, x);
      const match = decideMatch(w, contacts);
      const exp = f.expect as { contact: string; merged: boolean; mergedBy?: string };
      if (match) {
        const c = contacts.find((c) => c.id === match.contactId)!;
        expect({ merged: true, by: match.by, contact: c.key }, f.id).toEqual({ merged: exp.merged, by: exp.mergedBy, contact: exp.contact });
        // fill empty fields only
        c.emailNorm ??= w.email; c.phoneE164 ??= w.phone; c.companyNorm ??= w.company; c.nameNorm ??= w.name;
      } else {
        expect({ merged: false, contact: newContactKey(w) }, f.id).toEqual({ merged: exp.merged, contact: exp.contact });
        contacts.push({ id: `c${contacts.length + 1}`, key: newContactKey(w), emailNorm: w.email, phoneE164: w.phone, nameNorm: w.name, companyNorm: w.company });
      }
    }
    const t = fixtures.totals;
    expect({ duplicates, spam, contacts: contacts.length, hot }).toEqual({ duplicates: t.duplicates, spam: t.spam, contacts: t.contacts, hot: t.slackAlerts });
  });
});
