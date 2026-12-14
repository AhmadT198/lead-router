// `pnpm record:ai`: asks the live model chain (LLM_CHAIN, keys from .env) to read each demo sample message and the
// "reply as lead" text once, and writes the answers to fixtures/recordings/extract.json. AI_MODE=recorded replays
// them, so the public demo's samples cost nothing. Prints model names and scores only, never keys.
import { writeFileSync } from "node:fs";
import { ChainLlm } from "@lr/adapters";
import { bodyKey, DEFAULT_SCORING_RULES, PROMPT_VERSION, tierOf, type InboundMessage } from "@lr/core";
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

const entries: Record<string, { label: string; model: string; recordedAt: string; value: unknown }> = {};
for (const { label, msg } of messages) {
  const { value, model } = await llm.extract(msg, DEFAULT_SCORING_RULES);
  entries[bodyKey(msg.body)] = { label, model, recordedAt: new Date().toISOString(), value };
  console.log(`${label}: ${model}, score ${value.score}, ${tierOf(value)}`);
}
const out = new URL("../fixtures/recordings/extract.json", import.meta.url).pathname;
writeFileSync(out, JSON.stringify({ promptVersion: PROMPT_VERSION, note: "Live model answers for the demo's sample messages, written by pnpm record:ai. AI_MODE=recorded replays them.", entries }, null, 2) + "\n");
console.log(`wrote ${Object.keys(entries).length} recordings`);
