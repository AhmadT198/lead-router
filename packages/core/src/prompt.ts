// The extraction prompt. The same file is written into the n8n workflow by `pnpm n8n:sync`,
// and a test checks both copies are identical.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const PROMPT_VERSION = "extract-v1";
export const PROMPT_TEMPLATE = readFileSync(fileURLToPath(new URL("../prompt/extract.md", import.meta.url)), "utf8");

export const DEFAULT_SCORING_RULES = `The business is Pixel & Pine Studio, a small agency that builds websites, booking systems,
chatbots and automations for small businesses. Default currency: USD.
- Strong fit (raises the score): a clear project we build, a stated budget of $1,500 or more, a timeline within 3 months,
  a named business.
- Weak fit (lowers the score): no budget, vague need, hobby or personal projects, budgets under $500.
- 75 or above means a sales rep should reply today.`;

export function systemPrompt(scoringRules: string = DEFAULT_SCORING_RULES): string {
  return PROMPT_TEMPLATE.replace("{{SCORING_RULES}}", scoringRules.trim());
}

/** The user turn: the message, quoted and labelled as data. */
export function userPrompt(m: { channel: string; body: string; from: { name?: string; email?: string; phone?: string } }): string {
  const meta = [`channel: ${m.channel}`, m.from.name && `sender name: ${m.from.name}`, m.from.email && `sender email: ${m.from.email}`, m.from.phone && `sender phone: ${m.from.phone}`]
    .filter(Boolean).join("\n");
  return `${meta}\n\nMessage (between the markers):\n<<<\n${m.body}\n>>>`;
}

/** Whitespace- and case-insensitive key for a message body: recordings and the mock LLM look replies up by it. */
export function bodyKey(body: string): string {
  const norm = body.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
  return createHash("sha256").update(`${PROMPT_VERSION}\n${norm}`).digest("hex").slice(0, 32);
}
