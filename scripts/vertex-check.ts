// `pnpm vertex:check`: reads one made-up message with Gemini on Google Cloud (billed, about $0.001), through the
// app's own prompt, tool and reply check. Needs GOOGLE_VERTEX_PROJECT and GOOGLE_APPLICATION_CREDENTIALS in .env.
import { ChainLlm } from "@lr/adapters";
import { DEFAULT_SCORING_RULE_LIST, DEFAULT_WRITING_RULES, rulesText } from "@lr/core";

const llm = new ChainLlm({
  specs: [process.env.VERTEX_SPEC || "vertex:gemini-3.5-flash-lite"],
  keys: { vertex: { project: process.env.GOOGLE_VERTEX_PROJECT ?? "", location: process.env.GOOGLE_VERTEX_LOCATION || "global" } },
});
const t = performance.now();
const r = await llm.extract(
  { channel: "whatsapp", externalId: "vertex-check", from: { name: "Demo user", phone: "+12005550100" }, receivedAt: new Date().toISOString(), body: "Hi, we urgently need a booking website for our clinic, budget $3k, can you start ASAP?" },
  { scoring: rulesText(DEFAULT_SCORING_RULE_LIST), writing: rulesText(DEFAULT_WRITING_RULES) },
);
const { score, need, budget, urgency } = r.value;
console.log(JSON.stringify({ model: r.model, ms: Math.round(performance.now() - t), usage: r.usage, score, need, budget, urgency }, null, 2));
