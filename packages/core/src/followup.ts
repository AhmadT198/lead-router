// The follow-up sequence: day 0, 2 and 5 after a contact first writes. Same texts in the n8n edition (n8n/code/lib.js).
import type { LeadExtraction } from "./schema";

export const FOLLOWUP_DAYS = [0, 2, 5] as const;
const SIGN = "– Demo Studio";

/** "Sara Khan" is greeted as Sara, but "Demo user 1" by its whole name: "Hi Demo" isn't one. */
export const greetName = (displayName: string | null) => { const n = displayName?.trim() || ""; return (/\d$/.test(n) ? n : n.split(/\s+/)[0]) || null; };

/** All the reply writer is told about a lead: checked values, not the message, so nothing in it can instruct the writer directly. */
export type DraftFacts = { firstName: string | null; need: string; timeline: string | null; language: string };
export const factsOf = (displayName: string | null, x: Pick<LeadExtraction, "need" | "timeline" | "language">): DraftFacts =>
  ({ firstName: greetName(displayName), need: x.need, timeline: x.timeline, language: x.language });

/**
 * The model's text for follow-up n (1..3) when it wrote one; otherwise the built-in text. The built-in texts never
 * quote `need`: that is our own note about the person ("The user wants…"), not something to send them.
 */
export function followupText(n: number, p: { displayName: string | null; suggestedReply?: string; followups?: string[] }): string {
  const draft = p.followups?.[n - 1]?.trim();
  if (draft) return draft;
  const first = greetName(p.displayName) || "there";
  if (n === 1) return p.suggestedReply?.trim() || `Thanks for reaching out! We'll be in touch shortly. ${SIGN}`;
  if (n === 2) return `Hi ${first}, just checking in on your message. Would a short call this week work? ${SIGN}`;
  return `Hi ${first}, one last note from us. If you'd still like help with this, just reply here and we'll pick it up. ${SIGN}`;
}
