// The tier is decided here, in code, from the model's score: the model scores, it doesn't label.
// Same thresholds in the n8n Code node (n8n/lead-router.workflow.json, node "Tier").
import type { LeadExtraction, Tier } from "./schema";

export const HOT_AT = 75;
export const WARM_AT = 40;

export function tierOf(x: Pick<LeadExtraction, "score" | "isSpam">): Tier {
  if (x.isSpam) return "spam";
  if (x.score >= HOT_AT) return "hot";
  if (x.score >= WARM_AT) return "warm";
  return "cold";
}
