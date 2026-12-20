// `pnpm record:ai`: asks the live model chain (LLM_CHAIN, keys from .env) to read each demo sample message and the
// "reply as lead" text once, and writes the answers to fixtures/recordings/extract.json. AI_MODE=recorded replays
// them, so the public demo's samples cost nothing. Prints model names and scores only, never keys.
import { writeFileSync } from "node:fs";
import { ChainLlm } from "@lr/adapters";
import { bodyKey, DEFAULT_RULES, PROMPT_VERSION, tierOf, type InboundMessage } from "@lr/core";
import { byId, PRESETS, REPLY_TEXT } from "@lr/service/demo-presets";

const env = process.env;
const specs = (env.LLM_CHAIN ?? "").split(",").map((s) => s.trim()).filter(Boolean);
if (!specs.length) throw new Error("LLM_CHAIN is empty");
const llm = new ChainLlm({ specs, keys: { google: env.GOOGLE_API_KEY, nvidia: env.NVIDIA_API_KEY, openrouter: env.OPENROUTER_API_KEY } });

const messages: { label: string; msg: InboundMessage }[] = [
  ...PRESETS.map((p) => {
    const m = byId.get(p.id)!.message;
    return { label: p.id, msg: { channel: m.channel, externalId: `record-${p.id}`, from: m.from, body: m.body, receivedAt: new Date().toISOString() } };
  }),
  // No sender: the reply is replayed for every contact, so it must not carry one person's name or number.
  { label: "reply", msg: { channel: "whatsapp", externalId: "record-reply", from: {}, body: REPLY_TEXT, receivedAt: new Date().toISOString() } },
];

type Usage = { inputTokens?: number; outputTokens?: number };
const entries: Record<string, { label: string; model: string; recordedAt: string; ms: number; usage?: Usage; value: unknown }> = {};
for (const { label, msg } of messages) {
  // ms: wall time of the whole call (including any fallback down the chain); replays show it as the Read time.
  const t0 = performance.now();
  const { value, model, usage } = await llm.extract(msg, DEFAULT_RULES);
  const ms = Math.round(performance.now() - t0);
  entries[bodyKey(msg.body)] = { label, model, recordedAt: new Date().toISOString(), ms, usage, value };
  console.log(`${label}: ${model}, ${ms} ms, score ${value.score}, ${tierOf(value)}, tokens in ${usage?.inputTokens ?? "?"} / out ${usage?.outputTokens ?? "?"}`);
}
// Token use per read, over the samples whose provider reported it (the site's proof strip quotes this).
const counted = Object.values(entries).filter((e) => e.usage?.inputTokens != null && e.usage?.outputTokens != null);
const avg = (f: (u: Usage) => number) => Math.round(counted.reduce((a, e) => a + f(e.usage!), 0) / Math.max(counted.length, 1));
const tokens = counted.length ? { counted: counted.length, of: Object.keys(entries).length, avgInput: avg((u) => u.inputTokens!), avgOutput: avg((u) => u.outputTokens!), models: [...new Set(counted.map((e) => e.model))] } : null;
console.log(tokens ? `tokens per read: ${tokens.avgInput} in + ${tokens.avgOutput} out (avg of ${tokens.counted}/${tokens.of})` : "no provider reported token usage");
const out = new URL("../fixtures/recordings/extract.json", import.meta.url).pathname;
writeFileSync(out, JSON.stringify({ promptVersion: PROMPT_VERSION, note: "Live model answers for the demo's sample messages, written by pnpm record:ai. AI_MODE=recorded replays them.", tokens, entries }, null, 2) + "\n");
console.log(`wrote ${Object.keys(entries).length} recordings`);
