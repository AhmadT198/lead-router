// The public demo's samples use placeholder people ("Demo user 1" … "Demo user 5") whose names are close to each
// other by design. This checks they still read as different people: the only merge is the one the demo shows
// (Demo user 1 writing again by form with the same phone).
import { describe, expect, it } from "vitest";
import samples from "../../../fixtures/demo-samples.json" with { type: "json" };
import { decideMatch, identityOf, type ContactLike, type InboundMessage, type LeadExtraction } from "../src";

type Sample = { id: string; message: Pick<InboundMessage, "from">; extraction: LeadExtraction; expect: { merged?: boolean; mergedBy?: string } };

describe("demo samples", () => {
  it("merge only the intended pair, by phone", () => {
    const contacts: (ContactLike & { from: string })[] = [];
    const merges: string[] = [];
    for (const s of samples.leads as Sample[]) {
      if (s.extraction.isSpam) continue;
      const who = identityOf(s.message, s.extraction);
      const m = decideMatch(who, contacts);
      if (m) {
        const c = contacts.find((x) => x.id === m.contactId)!;
        merges.push(`${s.id}->${c.from}:${m.by}`);
        c.emailNorm ??= who.email; c.phoneE164 ??= who.phone; c.companyNorm ??= who.company;
      } else {
        contacts.push({ id: s.id, from: s.id, emailNorm: who.email, phoneE164: who.phone, nameNorm: who.name, companyNorm: who.company });
      }
      expect(!!m).toBe(!!s.expect.merged);
    }
    expect(merges).toEqual(["D02->D01:phone"]);
    expect(contacts).toHaveLength(5);
  });

  it("use placeholder names only", () => {
    for (const s of samples.leads as Sample[]) {
      const name = s.message.from.name ?? "";
      expect(name).toMatch(/^Demo (user \d|sender)$/);
      if (s.message.from.email) expect(s.message.from.email).toMatch(/\.example$/);
    }
  });
});
