// The follow-up sequence: day 0, 2 and 5 after a contact first writes. Same texts in the n8n edition (n8n/code/lib.js).
export const FOLLOWUP_DAYS = [0, 2, 5] as const;
const SIGN = "– Demo Studio";

/** The model's draft for follow-up n (1..3) when it wrote one; otherwise the built-in text. */
export function followupText(n: number, p: { displayName: string | null; need: string; suggestedReply: string; followups?: string[] }): string {
  const draft = p.followups?.[n - 1]?.trim();
  if (draft) return draft;
  const first = p.displayName?.split(/\s+/)[0] || "there";
  if (n === 1) return p.suggestedReply.trim() || `Thanks for reaching out! We'll be in touch shortly. ${SIGN}`;
  if (n === 2) return `Hi ${first}, just checking in on your message about: ${p.need} Would a short call this week work? ${SIGN}`;
  return `Hi ${first}, one last note from us. If you'd still like help with this, just reply here and we'll pick it up. ${SIGN}`;
}
