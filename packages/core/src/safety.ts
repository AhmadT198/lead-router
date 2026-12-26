// The safety net around the AI: its answer is checked against the message before anything acts on it. A model can
// answer the same message differently twice, so no single answer may lose a person or invent a fact about them.
//   - "Spam" stands only when the message itself also reads like a sales pitch or a scam. Otherwise the person is kept.
//   - An email, phone, name or company that isn't in the message is dropped, so it can't merge two customers.
//   - A budget that isn't in the message is pointed out.
//   - No answer at all still makes a lead, for a person to read.
// Same rules in the n8n edition (n8n/code/lib.js); suite/test/n8n-lib.test.ts checks they agree.
import { normCompany, normEmail, normName } from "./normalize";
import type { InboundMessage, LeadExtraction } from "./schema";

export type Review = { kind: "not-spam" | "unread" | "contact" | "budget" | "released"; note: string };
export type Checked = { reading: LeadExtraction; review: Review[] };
type Msg = Pick<InboundMessage, "from" | "body">;

const LATIN_DIGITS = (s: string) => s.replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x660)).replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x6f0));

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
export function looksLikeSpam(body: string): boolean {
  if (ASKS.test(body)) return false;
  return PITCH.some((r) => r.test(body)) || HINTS.filter((r) => r.test(body)).length >= 2;
}

// The scale written right after a number ("2k", "5 mille", "3 آلاف").
const THOUSAND = /^\s?(?:k|thousand|grand|mil|mille|tausend|ألف|الف|آلاف)(?!\p{L})/iu, MILLION = /^\s?(?:m|mio|million|millones|مليون)(?!\p{L})/iu, LAKH = /^\s?lakh/i;
const UNITS: Record<string, number> = { a: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const SCALES: Record<string, number> = { hundred: 100, thousand: 1e3, grand: 1e3, million: 1e6 };
const RANGE = /\d\s?[km]?\s*(?:-|–|—|to|or|and|bis|und|et|e|y|a|à|o|إلى|الى)\s*[$€£]?\s?\d/i;
/** Is the budget a figure the message states ("$2k", "1.500 USD", "٣٠٠٠", or inside "5-10k")? */
export function budgetInMessage(body: string, amount: number): boolean {
  const text = LATIN_DIGITS(body);
  const found: number[] = [];
  for (const m of text.matchAll(/\d+(?:[.,'\u00a0 ]\d{3})+(?!\d)|\d+(?:[.,]\d+)?/g)) {
    const raw = m[0], after = text.slice(m.index + raw.length);
    const scale = THOUSAND.test(after) ? 1e3 : MILLION.test(after) ? 1e6 : LAKH.test(after) ? 1e5 : 1;
    const grouped = /\D\d{3}$/.test(raw); // "1.500" can be 1500 or 1.5
    if (grouped || !/\D/.test(raw)) found.push(Number(raw.replace(/\D/g, "")) * scale);
    if (/^\d+[.,]\d+$/.test(raw)) found.push(Number(raw.replace(",", ".")) * scale);
  }
  // "two thousand", "fifteen hundred" (English only; anything else in words is pointed out for a person to check)
  for (const [, unit, scale] of text.toLowerCase().matchAll(/\b([a-z]+) (hundred|thousand|grand|million)\b/g)) if (UNITS[unit!]) found.push(UNITS[unit!]! * SCALES[scale!]!);
  if (found.some((v) => Math.abs(v - amount) < 0.01)) return true;
  return RANGE.test(text) && found.some((v) => v < amount) && found.some((v) => v > amount);
}

export function emailInMessage(msg: Msg, email: string): boolean {
  const want = normEmail(email);
  const written = [msg.from.email || "", ...(msg.body.match(/[^\s@<>(),;:"]+@[^\s@<>(),;:"]+/g) || [])];
  return !!want && written.some((e) => normEmail(e.replace(/[.!?]+$/, "")) === want);
}

export function phoneInMessage(msg: Msg, phone: string): boolean {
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
export function nameInMessage(msg: Msg, words: string | null): boolean {
  if (!words || /[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u.test(msg.body)) return true;
  const said = (normName([msg.from.name || "", msg.from.email || "", msg.body].join(" ")) || "").split(" ");
  const joined = said.join(""); // "BrightSmile", brightsmile-dental.example
  return words.split(" ").every((w) => w.length < 2 || said.includes(w) || (w.length >= 4 && joined.includes(w)));
}

// Words from a job title or a job post's heading, never from a person's name.
const JOB_WORDS = /\b(?:experts?|specialists?|developers?|designers?|engineers?|consultants?|freelancers?|seeking|needed|wanted|hiring|looking for)\b/i;
/** "AI automation Expert" is who they want to hire, not who wrote. Long names are fine (up to six words). */
export function looksLikeName(name: string): boolean {
  return !JOB_WORDS.test(name) && name.trim().split(/\s+/).length <= 6;
}

/** What the AI drafted while believing it was spam ("No thank you.") is never offered (older stored answers have such drafts). */
export const NO_DRAFTS = { suggestedReply: undefined, followups: undefined };

/**
 * Compares the AI's answer with the message. Returns the answer to act on, and what a person should look at.
 * It never throws a lead away: the only correction to "spam" is towards keeping the person.
 */
export function checkReading(msg: Msg, x: LeadExtraction): Checked {
  const reading = { ...x };
  const review: Review[] = [];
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
export function unreadReading(msg: Msg): Checked {
  const need = msg.body.replace(/\s+/g, " ").trim();
  return {
    reading: { name: null, company: null, email: null, phone: null, need: need.length > 160 ? need.slice(0, 159) + "…" : need, budget: null, timeline: null,
      urgency: "medium", language: "und", score: 0, reason: "Not scored: the AI didn't answer.", isSpam: false },
    review: [{ kind: "unread", note: "The AI didn't answer, so this message hasn't been read or scored. Please read it yourself." }],
  };
}
