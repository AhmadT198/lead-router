// The two prompts: one call reads the message into a lead record, a second one writes the three replies from the
// checked facts. `pnpm n8n:build` writes the same files into the n8n workflow.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { DraftFacts } from "./followup";

export const PROMPT_VERSION = "extract-v5";
export const DRAFTS_VERSION = "drafts-v1";
export const PROMPT_TEMPLATE = readFileSync(fileURLToPath(new URL("../prompt/extract.md", import.meta.url)), "utf8");
export const DRAFTS_TEMPLATE = readFileSync(fileURLToPath(new URL("../prompt/drafts.md", import.meta.url)), "utf8");

/** The rubric, one rule per line, as the demo shows and edits it. The first line says what the business is. */
export const DEFAULT_SCORING_RULE_LIST: readonly string[] = [
  "The business: Demo Studio, a small agency that builds websites, booking systems, chatbots and automations for small businesses. Default currency: USD.",
  "Raises the score: a clear project we build.",
  "Raises the score: a stated budget of $1,500 or more.",
  "Raises the score: a timeline within 3 months.",
  "Raises the score: a named business.",
  "Lowers the score: no budget, or a vague need.",
  "Lowers the score: a hobby or personal project.",
  "Lowers the score: a budget under $500.",
  "75 or above means a sales rep should reply today.",
];

/** How the model writes the three follow-ups (day 0, 2 and 5). */
export const DEFAULT_WRITING_RULES: readonly string[] = [
  "Day 0 thanks them for their message and says what happens next.",
  "Day 2 checks in and offers a short call.",
  "Day 5 is a last, polite note that leaves the door open.",
  "At most 3 sentences each.",
  "Write in the lead's language.",
  "Never promise prices or dates.",
  "Sign as Demo Studio.",
];

/** Limits on a rule list someone edits (the demo's visitors included). */
export const RULES_MAX = 15;
export const RULE_MAX_CHARS = 200;

export const rulesText = (list: readonly string[]) => list.map((r) => `- ${r.trim()}`).join("\n");
export const sameRules = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((r, i) => r.trim() === b[i]!.trim());

export const DEFAULT_SCORING_RULES = rulesText(DEFAULT_SCORING_RULE_LIST);

/**
 * The rules a lead's two calls run under, as text. `custom` (reading) and `customWriting` (the replies) are set when
 * they differ from the defaults: recorded answers were made under the defaults, so they must not be replayed then.
 */
export type PromptRules = { scoring: string; writing: string; custom?: boolean; customWriting?: boolean };
export const DEFAULT_RULES: PromptRules = { scoring: DEFAULT_SCORING_RULES, writing: rulesText(DEFAULT_WRITING_RULES) };

export function systemPrompt(rules: PromptRules = DEFAULT_RULES): string {
  return PROMPT_TEMPLATE.replace("{{SCORING_RULES}}", () => rules.scoring.trim());
}

/** The scoring list's first line says what the business is; the writer needs that line and none of the others. */
export const businessLine = (scoring: string) => scoring.split("\n").map((l) => l.replace(/^- /, "").trim()).find((l) => /^the business:/i.test(l)) ?? "";
export function draftsPrompt(rules: PromptRules = DEFAULT_RULES): string {
  return DRAFTS_TEMPLATE.replace("{{BUSINESS}}", () => businessLine(rules.scoring)).replace("{{WRITING_RULES}}", () => rules.writing.trim());
}
/** The writer's user turn: the checked facts, never the message itself. */
export const factsPrompt = (f: DraftFacts) => JSON.stringify(f, null, 1);
/** Recorded replies are looked up by the exact facts they were written from. */
export const factsKey = (f: DraftFacts) => createHash("sha256").update(`${DRAFTS_VERSION}\n${factsPrompt(f)}`).digest("hex").slice(0, 32);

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
