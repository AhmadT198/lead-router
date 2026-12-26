// A demo board's own rules: how the model scores a lead, how it writes the follow-ups, and whether follow-ups go
// out on their own (Auto-send) or wait for a person (Require approval). Outside the demo the tenant's scoring rules,
// the default writing rules and FOLLOWUP_SEND_MODE apply.
import { z } from "zod";
import {
  businessLine, DEFAULT_SCORING_RULE_LIST, DEFAULT_SCORING_RULES, DEFAULT_WRITING_RULES, RULE_MAX_CHARS, RULES_MAX, rulesText, sameRules, type PromptRules,
} from "@lr/core";
import { db } from "@lr/db";
import { config } from "./config";

export type SendMode = "auto" | "approval";

export const RuleList = z.array(z.string().trim().min(1).max(RULE_MAX_CHARS)).min(1).max(RULES_MAX);

const asList = (v: unknown, fallback: readonly string[]): string[] => {
  const p = RuleList.safeParse(v);
  return p.success ? p.data : [...fallback];
};

export type BoardRules = { scoring: string[]; writing: string[]; sendMode: SendMode; scoringDefault: boolean; writingDefault: boolean };

/**
 * The board's rules, defaults filled in. A demo board is saved (with Require approval) before its first message;
 * anything without a saved board (real traffic, test labels) follows FOLLOWUP_SEND_MODE.
 */
export async function boardRules(sandboxId: string): Promise<BoardRules> {
  const sb = sandboxId ? await db().sandbox.findUnique({ where: { id: sandboxId }, select: { scoringRules: true, writingRules: true, sendMode: true } }) : null;
  const scoring = asList(sb?.scoringRules, DEFAULT_SCORING_RULE_LIST);
  const writing = asList(sb?.writingRules, DEFAULT_WRITING_RULES);
  return {
    scoring, writing, sendMode: sb?.sendMode ?? config().FOLLOWUP_SEND_MODE,
    scoringDefault: sameRules(scoring, DEFAULT_SCORING_RULE_LIST), writingDefault: sameRules(writing, DEFAULT_WRITING_RULES),
  };
}

/** The rules a lead's two calls run under. `custom` and `customWriting` stop recorded answers (made under the defaults) from replaying. */
export async function promptRulesFor(tenant: { scoringRules: string }, sandboxId: string): Promise<PromptRules> {
  if (!sandboxId) return { scoring: tenant.scoringRules, writing: rulesText(DEFAULT_WRITING_RULES) };
  const r = await boardRules(sandboxId);
  return { scoring: rulesText(r.scoring), writing: rulesText(r.writing), custom: !r.scoringDefault,
    customWriting: !r.writingDefault || businessLine(rulesText(r.scoring)) !== businessLine(DEFAULT_SCORING_RULES) };
}

export async function sendModeFor(sandboxId: string): Promise<SendMode> {
  return sandboxId ? (await boardRules(sandboxId)).sendMode : config().FOLLOWUP_SEND_MODE;
}
