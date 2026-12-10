// Who is this? Exact keys first (email, then phone), then a careful fuzzy match.
// Fuzzy never merges on a similar name alone: it also needs the same company or the same company email domain,
// because merging two different people is worse than keeping a duplicate a human can merge later.
import type { CountryCode } from "libphonenumber-js";
import { companyDomain, normCompany, normEmail, normName, normPhone } from "./normalize";
import type { InboundMessage, LeadExtraction } from "./schema";
import { similarity } from "./similarity";

export const NAME_SIMILAR_AT = 0.6;
export const COMPANY_SIMILAR_AT = 0.6;

/** The identity of a sender: channel facts win over what the model read, because they can't be hallucinated. */
export type Identity = {
  email: string | null;
  phone: string | null;
  name: string | null; // normalized
  company: string | null; // normalized
  displayName: string | null;
  displayCompany: string | null;
};

export function identityOf(msg: Pick<InboundMessage, "from">, x: Pick<LeadExtraction, "name" | "company" | "email" | "phone">, region: CountryCode = "US"): Identity {
  const displayName = msg.from.name?.trim() || x.name?.trim() || null;
  return {
    email: normEmail(msg.from.email) ?? normEmail(x.email),
    phone: normPhone(msg.from.phone, region) ?? normPhone(x.phone, region),
    name: normName(displayName),
    company: normCompany(x.company),
    displayName,
    displayCompany: x.company?.trim() || null,
  };
}

export type ContactLike = { id: string; emailNorm: string | null; phoneE164: string | null; nameNorm: string | null; companyNorm: string | null };
export type Match = { contactId: string; by: "email" | "phone" | "fuzzy"; score?: number } | null;

/** Picks the contact this identity belongs to from the candidates the store found, or null for a new contact. */
export function decideMatch(who: Identity, candidates: ContactLike[]): Match {
  if (who.email) {
    const c = candidates.find((c) => c.emailNorm === who.email);
    if (c) return { contactId: c.id, by: "email" };
  }
  if (who.phone) {
    const c = candidates.find((c) => c.phoneE164 === who.phone);
    if (c) return { contactId: c.id, by: "phone" };
  }
  if (!who.name) return null;
  const domain = companyDomain(who.email);
  let best: { c: ContactLike; s: number } | null = null;
  for (const c of candidates) {
    if (!c.nameNorm) continue;
    // A candidate with a different email AND a different phone is someone else, however similar the name.
    if (who.email && c.emailNorm && who.email !== c.emailNorm && who.phone && c.phoneE164 && who.phone !== c.phoneE164) continue;
    const s = similarity(who.name, c.nameNorm);
    if (s < NAME_SIMILAR_AT) continue;
    const sameCompany = !!who.company && !!c.companyNorm && similarity(who.company, c.companyNorm) >= COMPANY_SIMILAR_AT;
    const sameDomain = !!domain && domain === companyDomain(c.emailNorm);
    if (!sameCompany && !sameDomain) continue;
    if (!best || s > best.s) best = { c, s };
  }
  return best ? { contactId: best.c.id, by: "fuzzy", score: Math.round(best.s * 100) / 100 } : null;
}

/**
 * The lock held while deciding who a message is from: one per tenant and sandbox, not one per person.
 * Per-person keys (email, phone, name) can't protect a fuzzy match: "omar haddad" on WhatsApp and "omar hadad"
 * on the form share no key, so two workers would both see no match and both create a contact. The section under
 * this lock is short (one candidate query, one insert), so serializing it costs little.
 */
export function dedupeLockKey(tenantId: string, sandboxId: string): string {
  return `lr:lock:${tenantId}:${sandboxId || "-"}:dedupe`;
}

/**
 * The key a contact is known by outside our database (HubSpot property `lr_key`, sheet rows, the suite).
 * Set once when the contact is created and never changed, so a contact that later gains an email keeps its key.
 */
export function newContactKey(who: Identity): string {
  return who.email ?? who.phone ?? `name:${who.name ?? "unknown"}`;
}
