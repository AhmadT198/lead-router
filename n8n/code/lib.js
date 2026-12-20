// The n8n edition's matching rules: the same rules as packages/core (normalize.ts, similarity.ts, dedupe.ts, tier.ts),
// in plain JavaScript because n8n Code nodes can't import packages. n8n/build.ts inlines this file into the Code
// nodes ("export " is stripped). test/n8n-lib.test.ts checks it agrees with the TypeScript rules on every fixture.
//
// One known difference, on purpose: phone numbers. The production edition uses libphonenumber (any country, national
// formats); n8n's sandbox can't load it, so this handles international numbers and US 10-digit numbers only.

export const HOT_AT = 75;
export const WARM_AT = 40;
export const NAME_SIMILAR_AT = 0.6;
export const COMPANY_SIMILAR_AT = 0.6;

export function tierOf(x) {
  if (x.isSpam) return "spam";
  if (x.score >= HOT_AT) return "hot";
  if (x.score >= WARM_AT) return "warm";
  return "cold";
}

export function normEmail(raw) {
  const e = (raw || "").trim().toLowerCase().replace(/^mailto:/, "");
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : null;
}

export function normPhone(raw) {
  const s = (raw || "").trim();
  if (!s) return null;
  const digits = s.replace(/\D/g, "");
  if (s.startsWith("+") && digits.length >= 8 && digits.length <= 15) return "+" + digits;
  if (digits.length >= 11 && digits.length <= 15) return "+" + digits;
  if (digits.length === 10) return "+1" + digits;
  return null;
}

const TITLES = ["dr", "mr", "mrs", "ms", "miss", "prof", "sir", "eng"];
export function normName(raw) {
  const words = (raw || "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter((w) => w && !TITLES.includes(w));
  return words.length ? words.join(" ") : null;
}

const COMPANY_NOISE = ["inc", "llc", "ltd", "co", "corp", "gmbh", "sa", "srl", "the", "and", "dental", "clinic", "clinics", "studio", "agency", "group"];
export function normCompany(raw) {
  const n = normName(raw);
  if (!n) return null;
  const kept = n.split(" ").filter((w) => !COMPANY_NOISE.includes(w));
  return kept.length ? kept.join(" ") : n;
}

const FREE_MAIL = ["gmail.com", "googlemail.com", "yahoo.com", "outlook.com", "hotmail.com", "live.com", "icloud.com", "aol.com", "proton.me", "protonmail.com", "gmx.com", "mail.com", "yandex.com", "mailbox.example"];
export function companyDomain(email) {
  const d = email ? email.split("@")[1] : null;
  return d && !FREE_MAIL.includes(d) ? d : null;
}

export function trigrams(s) {
  const out = new Set();
  for (const word of s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)) {
    const w = "  " + word + " ";
    for (let i = 0; i + 3 <= w.length; i++) out.add(w.slice(i, i + 3));
  }
  return out;
}
export function similarity(a, b) {
  const A = trigrams(a), B = trigrams(b);
  if (!A.size && !B.size) return 0;
  let both = 0;
  for (const t of A) if (B.has(t)) both++;
  return both / (A.size + B.size - both);
}

/** Channel facts win over what the model read: they can't be hallucinated. */
export function identityOf(msg, x) {
  const displayName = (msg.from.name || "").trim() || (x.name || "").trim() || null;
  return {
    email: normEmail(msg.from.email) || normEmail(x.email),
    phone: normPhone(msg.from.phone) || normPhone(x.phone),
    name: normName(displayName),
    company: normCompany(x.company),
    displayName,
    displayCompany: (x.company || "").trim() || null,
  };
}

/** candidates: [{ id, emailNorm, phoneE164, nameNorm, companyNorm }] */
export function decideMatch(who, candidates) {
  if (who.email) { const c = candidates.find((c) => c.emailNorm === who.email); if (c) return { contactId: c.id, by: "email" }; }
  if (who.phone) { const c = candidates.find((c) => c.phoneE164 === who.phone); if (c) return { contactId: c.id, by: "phone" }; }
  if (!who.name) return null;
  const domain = companyDomain(who.email);
  let best = null;
  for (const c of candidates) {
    if (!c.nameNorm) continue;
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

export function newContactKey(who) {
  return who.email || who.phone || "name:" + (who.name || "unknown");
}

/** The user turn, byte-for-byte what packages/core/src/prompt.ts userPrompt() builds. */
export function userPrompt(m) {
  const meta = ["channel: " + m.channel, m.from.name && "sender name: " + m.from.name, m.from.email && "sender email: " + m.from.email, m.from.phone && "sender phone: " + m.from.phone]
    .filter(Boolean).join("\n");
  return meta + "\n\nMessage (between the markers):\n<<<\n" + m.body + "\n>>>";
}

export const FOLLOWUP_DAYS = [0, 2, 5];
/** Same texts as packages/core/src/followup.ts. */
export function followupText(n, p) {
  const draft = ((p.followups || [])[n - 1] || "").trim();
  if (draft) return draft;
  const SIGN = "– Demo Studio";
  const first = (p.displayName || "").split(/\s+/)[0] || "there";
  if (n === 1) return (p.suggestedReply || "").trim() || "Thanks for reaching out! We'll be in touch shortly. " + SIGN;
  if (n === 2) return "Hi " + first + ", just checking in on your message about: " + p.need + " Would a short call this week work? " + SIGN;
  return "Hi " + first + ", one last note from us. If you'd still like help with this, just reply here and we'll pick it up. " + SIGN;
}
