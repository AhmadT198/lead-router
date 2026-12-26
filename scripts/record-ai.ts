// `pnpm record:ai`: asks the live model chain (LLM_CHAIN, keys from .env) to read each demo sample message and the
// "reply as lead" text once, then to write the replies for each sample lead that isn't spam, and writes the answers to fixtures/recordings/extract.json. AI_MODE=recorded replays
// them, so the public demo's samples cost nothing. Prints model names and scores only, never keys.
import { writeFileSync } from "node:fs";
import { ChainLlm } from "@lr/adapters";
import { bodyKey, checkReading, DEFAULT_RULES, DRAFTS_VERSION, factsKey, factsOf, identityOf, PROMPT_VERSION, tierOf, type InboundMessage } from "@lr/core";
import { byId, PRESETS, REPLY_TEXT } from "@lr/service/demo-presets";
import { ownIdentityOnly } from "@lr/service/recorded";

const env = process.env;
const specs = (env.LLM_CHAIN ?? "").split(",").map((s) => s.trim()).filter(Boolean);
if (!specs.length) throw new Error("LLM_CHAIN is empty");
const llm = new ChainLlm({ specs, keys: { google: env.GOOGLE_API_KEY, nvidia: env.NVIDIA_API_KEY, openrouter: env.OPENROUTER_API_KEY, vertex: { project: env.GOOGLE_VERTEX_PROJECT ?? "", location: env.GOOGLE_VERTEX_LOCATION || "global" } } });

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
const drafts: typeof entries = {};
const perLead: Usage[] = []; // both calls together
for (const { label, msg } of messages) {
  // ms: wall time of the whole call (including any fallback down the chain); replays show it as the Read time.
  const t0 = performance.now();
  const { value, model, usage } = await llm.extract(msg, DEFAULT_RULES);
  const ms = Math.round(performance.now() - t0);
  entries[bodyKey(msg.body)] = { label, model, recordedAt: new Date().toISOString(), ms, usage, value };
  console.log(`${label}: ${model}, ${ms} ms, score ${value.score}, ${tierOf(value)}, tokens in ${usage?.inputTokens ?? "?"} / out ${usage?.outputTokens ?? "?"}`);
  // The replies, from the same facts a replay will have (see the pipeline's schedule step).
  const { reading } = checkReading(msg, ownIdentityOnly(value, msg.body));
  let wrote: Usage | undefined = { inputTokens: 0, outputTokens: 0 };
  if (label !== "reply" && !reading.isSpam) {
    const facts = factsOf(identityOf(msg, reading, "US").displayName, reading);
    const t1 = performance.now();
    const d = await llm.draft(facts, DEFAULT_RULES);
    drafts[factsKey(facts)] = { label, model: d.model, recordedAt: new Date().toISOString(), ms: Math.round(performance.now() - t1), usage: d.usage, value: d.messages };
    wrote = d.usage;
    console.log(`  replies: ${d.model}, ${drafts[factsKey(facts)]!.ms} ms, tokens in ${d.usage?.inputTokens ?? "?"} / out ${d.usage?.outputTokens ?? "?"}`);
  }
  if (label !== "reply" && usage?.inputTokens != null && usage.outputTokens != null && wrote?.inputTokens != null && wrote.outputTokens != null)
    perLead.push({ inputTokens: usage.inputTokens + wrote.inputTokens, outputTokens: usage.outputTokens + wrote.outputTokens });
}
// Token use per lead, reading and replies together, over the sample leads (the site's proof strip quotes this).
const avg = (f: (u: Usage) => number) => Math.round(perLead.reduce((a, u) => a + f(u), 0) / Math.max(perLead.length, 1));
const tokens = perLead.length ? { counted: perLead.length, of: PRESETS.length, avgInput: avg((u) => u.inputTokens!), avgOutput: avg((u) => u.outputTokens!), models: [...new Set([...Object.values(entries), ...Object.values(drafts)].map((e) => e.model))] } : null;
console.log(tokens ? `tokens per lead: ${tokens.avgInput} in + ${tokens.avgOutput} out (avg of ${tokens.counted}/${tokens.of})` : "no provider reported token usage");
const out = new URL("../fixtures/recordings/extract.json", import.meta.url).pathname;
writeFileSync(out, JSON.stringify({ promptVersion: PROMPT_VERSION, draftsVersion: DRAFTS_VERSION, note: "Live model answers for the demo's sample messages, written by pnpm record:ai. AI_MODE=recorded replays them.", tokens, entries, drafts }, null, 2) + "\n");
console.log(`wrote ${Object.keys(entries).length} recordings and ${Object.keys(drafts).length} sets of replies`);
