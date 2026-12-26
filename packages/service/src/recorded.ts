// AI_MODE=recorded: the sample messages (and the demo's "reply as lead" text) get the reply a live model gave when
// `pnpm record:ai` was run, so clicking a sample costs nothing and always reads the same. Any other text goes to
// the live chain, which counts against the daily budget. Recordings are keyed by bodyKey (prompt version plus the
// normalized body), so editing the prompt makes them miss instead of replaying stale answers.
import { nullWords } from "@lr/adapters";
import { bodyKey, Drafts, factsKey, LeadExtraction, type DraftFacts, type InboundMessage, type Llm, type PromptRules } from "@lr/core";
import recordings from "../../../fixtures/recordings/extract.json" with { type: "json" };

export type Recording = { label?: string; model: string; recordedAt: string; ms?: number; value: unknown };

/**
 * `ownRules`: the board has its own rules, and recordings were made under the defaults, so only the "reply as lead"
 * text replays (it joins an existing lead and starts nothing, so its score doesn't matter).
 */
export function recordingFor(body: string, o: { ownRules?: boolean } = {}): { value: LeadExtraction; model: string; liveMs?: number } | null {
  const r = (recordings.entries as Record<string, Recording>)[bodyKey(body)];
  if (!r || (o.ownRules && r.label !== "reply")) return null;
  const v = LeadExtraction.safeParse(r.value);
  return v.success ? { value: ownIdentityOnly(nullWords(v.data), body), model: `${r.model} (recorded ${r.recordedAt.slice(0, 10)})`, ...(r.ms != null && { liveMs: r.ms }) } : null;
}

/** The replies recorded for exactly these facts (a sample lead), if any. */
export function recordedDrafts(facts: DraftFacts): { messages: string[]; model: string; liveMs?: number } | null {
  const r = (recordings.drafts as Record<string, Recording>)[factsKey(facts)];
  const v = Drafts.safeParse(r?.value);
  return r && v.success ? { messages: v.data, model: `${r.model} (recorded ${r.recordedAt.slice(0, 10)})`, ...(r.ms != null && { liveMs: r.ms }) } : null;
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

/**
 * `pace`: answer after the time the live model took when the answer was recorded, so the board's wait at Read is the
 * real one, not an instant replay. Off in tests (NODE_ENV=test), which only care about the answer.
 */
export class RecordedLlm implements Llm {
  constructor(private live: Llm, private pace = process.env.NODE_ENV !== "test") {}
  async extract(msg: InboundMessage, rules: PromptRules) {
    // Recordings were made under the default rules: a board with its own rules gets a live answer.
    const r = recordingFor(msg.body, { ownRules: rules.custom });
    if (!r) return this.live.extract(msg, rules);
    return this.paced(r);
  }
  async draft(facts: DraftFacts, rules: PromptRules) {
    const r = rules.customWriting ? null : recordedDrafts(facts);
    if (r) return this.paced(r);
    if (!this.live.draft) throw new Error("no live model to write the replies");
    return this.live.draft(facts, rules);
  }
  private async paced<T extends { liveMs?: number }>(r: T): Promise<T> {
    if (this.pace && r.liveMs) await new Promise((ok) => setTimeout(ok, Math.min(r.liveMs!, 15_000)));
    return r;
  }
}
