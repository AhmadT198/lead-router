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

/** "Sara Khan" is greeted as Sara, but "Demo user 1" by its whole name. */
export function greetName(displayName) {
  const n = (displayName || "").trim();
  return (/\d$/.test(n) ? n : n.split(/\s+/)[0]) || null;
}
/** What the reply writer is told: checked facts, never the message. Same as factsOf + factsPrompt in packages/core. */
export function factsPrompt(displayName, x) {
  return JSON.stringify({ firstName: greetName(displayName), need: x.need, timeline: x.timeline, language: x.language }, null, 1);
}

export const FOLLOWUP_DAYS = [0, 2, 5];
/** Same texts as packages/core/src/followup.ts. The built-in ones never quote `need`: it is our own note, not a message. */
export function followupText(n, p) {
  const draft = ((p.followups || [])[n - 1] || "").trim();
  if (draft) return draft;
  const SIGN = "– Demo Studio";
  const first = greetName(p.displayName) || "there";
  if (n === 1) return (p.suggestedReply || "").trim() || "Thanks for reaching out! We'll be in touch shortly. " + SIGN;
  if (n === 2) return "Hi " + first + ", just checking in on your message. Would a short call this week work? " + SIGN;
  return "Hi " + first + ", one last note from us. If you'd still like help with this, just reply here and we'll pick it up. " + SIGN;
}

// ---------- the safety net: same rules as packages/core/src/safety.ts ----------
const LATIN_DIGITS = (s) => s.replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x660)).replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x6f0));

// Someone selling to us, or a scam. One of these is enough.
const PITCH = [
  /\b\d[\d.,]*\s*k?\+?\s+(?:(?:real|active|new|genuine|organic|instagram|tiktok|youtube)\s+)*(?:followers|likes|subscribers|views)\b/i,
  /\bguarantee[ds]?\b.{0,60}\b(?:page (?:1|one)|first page|google|rank|traffic|returns?|profits?|leads)\b/i,
  /\b(?:page (?:1|one)|first page|top) (?:on|of|in) google\b/i,
  /\b(?:high[- ]quality|dofollow|cheap|buy|da ?\d+\+?)\s+(?:seo\s+)?(?:backlinks?|guest posts?)\b/i,
  /\bdear (?:website|site|business|domain) owner\b/i,
  /\b(?:you(?:'ve|’ve| have)? won|claim your (?:prize|reward|gift)|lottery winner)\b/i,
  /\b(?:double your (?:money|crypto|bitcoin|investment)|guaranteed (?:returns?|profits?)|passive income|crypto (?:investment|signals?))\b/i,
  /\b(?:verify|confirm|unlock) your (?:account|password|wallet|bank)\b/i,
  /\bwe (?:can|will|offer|provide|sell)\b.{0,60}\b(?:seo|backlinks?|web traffic|email lists?|followers)\b/i,
];
// On their own these prove little (a customer can share a link); two together count.
const HINTS = [/\b(?:https?:\/\/|www\.|bit\.ly|tinyurl|t\.me|cutt\.ly)/i, /\blimited (?:time )?offer\b/i, /\b(?:only|just) [$€£]\s?\d/i, /!!!/, /\bclick (?:here|the link|below|now)?\b/i, /\b(?:unsubscribe|opt[- ]out)\b/i, /\b(?:buy|order|act) now\b/i, /\b100% (?:free|safe|legit|real)\b/i];
// Someone asking us for something. This wins over any sign of a pitch: when in doubt, keep the person.
const ASKS = /\b(?:we|i)(?:['’](?:re|m|d|ve))?(?:\s+(?:are|am|would|have|also|really|urgently|currently|just|do))*\s+(?:need|want|like|look(?:ing)?|search(?:ing)?|require)\b|\b(?:our|my) budget\b|\bhow much (?:for|is|are|does|do|would|will)\b|\bdo you (?:do|make|build|offer|design)\b/i;

/** Does the message itself read as someone selling to us, or a scam? Only then may the AI's "spam" stand. */
export function looksLikeSpam(body) {
  if (ASKS.test(body)) return false;
  return PITCH.some((r) => r.test(body)) || HINTS.filter((r) => r.test(body)).length >= 2;
}

// The scale written right after a number ("2k", "5 mille", "3 آلاف").
const THOUSAND = /^\s?(?:k|thousand|grand|mil|mille|tausend|ألف|الف|آلاف)(?!\p{L})/iu, MILLION = /^\s?(?:m|mio|million|millones|مليون)(?!\p{L})/iu, LAKH = /^\s?lakh/i;
const UNITS = { a: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const SCALES = { hundred: 100, thousand: 1e3, grand: 1e3, million: 1e6 };
const RANGE = /\d\s?[km]?\s*(?:-|–|—|to|or|and|bis|und|et|e|y|a|à|o|إلى|الى)\s*[$€£]?\s?\d/i;
/** Is the budget a figure the message states ("$2k", "1.500 USD", "٣٠٠٠", or inside "5-10k")? */
export function budgetInMessage(body, amount) {
  const text = LATIN_DIGITS(body);
  const found = [];
  for (const m of text.matchAll(/\d+(?:[.,'\u00a0 ]\d{3})+(?!\d)|\d+(?:[.,]\d+)?/g)) {
    const raw = m[0], after = text.slice(m.index + raw.length);
    const scale = THOUSAND.test(after) ? 1e3 : MILLION.test(after) ? 1e6 : LAKH.test(after) ? 1e5 : 1;
    const grouped = /\D\d{3}$/.test(raw); // "1.500" can be 1500 or 1.5
    if (grouped || !/\D/.test(raw)) found.push(Number(raw.replace(/\D/g, "")) * scale);
    if (/^\d+[.,]\d+$/.test(raw)) found.push(Number(raw.replace(",", ".")) * scale);
  }
  // "two thousand", "fifteen hundred" (English only; anything else in words is pointed out for a person to check)
  for (const [, unit, scale] of text.toLowerCase().matchAll(/\b([a-z]+) (hundred|thousand|grand|million)\b/g)) if (UNITS[unit]) found.push(UNITS[unit] * SCALES[scale]);
  if (found.some((v) => Math.abs(v - amount) < 0.01)) return true;
  return RANGE.test(text) && found.some((v) => v < amount) && found.some((v) => v > amount);
}

export function emailInMessage(msg, email) {
  const want = normEmail(email);
  const written = [msg.from.email || "", ...(msg.body.match(/[^\s@<>(),;:"]+@[^\s@<>(),;:"]+/g) || [])];
  return !!want && written.some((e) => normEmail(e.replace(/[.!?]+$/, "")) === want);
}

export function phoneInMessage(msg, phone) {
  const want = LATIN_DIGITS(phone).replace(/\D/g, "").replace(/^0+/, "");
  if (want.length < 7) return false;
  const runs = (msg.from.phone || "") + "\n" + msg.body;
  return (LATIN_DIGITS(runs).match(/\d[\d\s().\-/]*\d/g) || []).map((r) => r.replace(/\D/g, "").replace(/^0+/, ""))
    .some((r) => r.length >= 7 && (r === want || (r.length >= 8 && want.endsWith(r)) || (want.length >= 8 && r.endsWith(want))));
}

/**
 * Is every word of a name or company the AI read in the message? One shared word isn't enough: "a dental clinic" is not
 * "Bright Smile Dental". `words` is already normalized. Only Latin-script messages can be compared: elsewhere the AI
 * may spell it in Latin letters.
 */
export function nameInMessage(msg, words) {
  if (!words || /[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u.test(msg.body)) return true;
  const said = (normName([msg.from.name || "", msg.from.email || "", msg.body].join(" ")) || "").split(" ");
  const joined = said.join(""); // "BrightSmile", brightsmile-dental.example
  return words.split(" ").every((w) => w.length < 2 || said.includes(w) || (w.length >= 4 && joined.includes(w)));
}

// Words from a job title or a job post's heading, never from a person's name.
const JOB_WORDS = /\b(?:experts?|specialists?|developers?|designers?|engineers?|consultants?|freelancers?|seeking|needed|wanted|hiring|looking for)\b/i;
/** "AI automation Expert" is who they want to hire, not who wrote. Long names are fine (up to six words). */
export function looksLikeName(name) {
  return !JOB_WORDS.test(name) && name.trim().split(/\s+/).length <= 6;
}

/** What the AI drafted while believing it was spam ("No thank you.") is never offered: the built-in texts take over. */
export const NO_DRAFTS = { suggestedReply: undefined, followups: undefined };

/**
 * Compares the AI's answer with the message. Returns the answer to act on, and what a person should look at.
 * It never throws a lead away: the only correction to "spam" is towards keeping the person.
 */
export function checkReading(msg, x) {
  const reading = { ...x };
  const review = [];
  if (x.isSpam && !looksLikeSpam(msg.body)) {
    reading.isSpam = false;
    Object.assign(reading, NO_DRAFTS);
    review.push({ kind: "not-spam", note: "The AI called this spam, but the message doesn't read like a sales pitch or a scam, so it was kept." });
  }
  if (reading.isSpam) return { reading, review };
  if (x.email && !emailInMessage(msg, x.email)) {
    reading.email = null;
    review.push({ kind: "contact", note: "The AI gave an email address that isn't in the message (" + x.email + "). It wasn't used." });
  }
  if (x.phone && !phoneInMessage(msg, x.phone)) {
    reading.phone = null;
    review.push({ kind: "contact", note: "The AI gave a phone number that isn't in the message (" + x.phone + "). It wasn't used." });
  }
  if (x.name && !msg.from.name && !nameInMessage(msg, normName(x.name))) {
    reading.name = null;
    review.push({ kind: "contact", note: "The AI gave a name that isn't in the message (" + x.name + "). It wasn't used." });
  } else if (x.name && !msg.from.name && !looksLikeName(x.name)) {
    reading.name = null;
    review.push({ kind: "contact", note: "The AI gave a job title or a heading as the person's name (" + x.name + "). It wasn't used." });
  }
  if (x.company && !nameInMessage(msg, normCompany(x.company))) {
    reading.company = null;
    review.push({ kind: "contact", note: "The AI gave a company that isn't in the message (" + x.company + "). It wasn't used." });
  }
  if (x.budget && !budgetInMessage(msg.body, x.budget.amount)) {
    review.push({ kind: "budget", note: "The AI gave a budget of " + x.budget.amount + " " + x.budget.currency + ", but that figure isn't in the message." });
  }
  return { reading, review };
}

/** When the AI never answers: the message as it came, for a person to read. Nothing in it is guessed. */
export function unreadReading(msg) {
  const need = msg.body.replace(/\s+/g, " ").trim();
  return {
    reading: { name: null, company: null, email: null, phone: null, need: need.length > 160 ? need.slice(0, 159) + "…" : need, budget: null, timeline: null,
      urgency: "medium", language: "und", score: 0, reason: "Not scored: the AI didn't answer.", isSpam: false },
    review: [{ kind: "unread", note: "The AI didn't answer, so this message hasn't been read or scored. Please read it yourself." }],
  };
}
