// AI_MODE=recorded: the sample messages (and the demo's "reply as lead" text) get the reply a live model gave when
// `pnpm record:ai` was run, so clicking a sample costs nothing and always reads the same. Any other text goes to
// the live chain, which counts against the daily budget. Recordings are keyed by bodyKey (prompt version plus the
// normalized body), so editing the prompt makes them miss instead of replaying stale answers.
import { nullWords } from "@lr/adapters";
import { bodyKey, LeadExtraction, type InboundMessage, type Llm } from "@lr/core";
import recordings from "../../../fixtures/recordings/extract.json" with { type: "json" };

export type Recording = { model: string; recordedAt: string; value: unknown };

export function recordingFor(body: string): { value: LeadExtraction; model: string } | null {
  const r = (recordings.entries as Record<string, Recording>)[bodyKey(body)];
  if (!r) return null;
  const v = LeadExtraction.safeParse(r.value);
  return v.success ? { value: ownIdentityOnly(nullWords(v.data), body), model: `${r.model} (recorded ${r.recordedAt.slice(0, 10)})` } : null;
}

/**
 * A recording is replayed for whoever sends that text, but the model also read the recorded sender's details
 * (they're in the prompt). Keep a name, company, email or phone only if the message text itself contains it;
 * otherwise the replaying sender's own details apply. Without this, "Reply as lead" would hand every contact the
 * recorded lead's phone number.
 */
export function ownIdentityOnly(x: LeadExtraction, body: string): LeadExtraction {
  const text = body.toLowerCase();
  const digits = body.replace(/\D/g, "");
  const inText = (v: string | null) => (v && text.includes(v.toLowerCase()) ? v : null);
  const phoneInText = (v: string | null) => { const d = v?.replace(/\D/g, "") ?? ""; return d.length >= 7 && digits.includes(d) ? v : null; };
  return { ...x, name: inText(x.name), company: inText(x.company), email: inText(x.email), phone: phoneInText(x.phone) };
}

export class RecordedLlm implements Llm {
  constructor(private live: Llm) {}
  async extract(msg: InboundMessage, scoringRules: string) {
    return recordingFor(msg.body) ?? this.live.extract(msg, scoringRules);
  }
}
