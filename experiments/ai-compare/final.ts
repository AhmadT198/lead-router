// The app's own two calls (ChainLlm.extract, checkReading, ChainLlm.draft) on the same 100 messages, after the replies
// moved to their own call. Version D. Four at a time; resumable; every answer saved at once.
//   AI_COMPARE_SPEC=vertex:gemini-3.5-flash-lite tsx --env-file=.env experiments/ai-compare/final.ts
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { ChainLlm } from "@lr/adapters";
import { checkReading, factsOf, rulesText } from "@lr/core";
import { SPEC, type Msg } from "./proposal";
import { RULES } from "./rules";
const D = "load/out/ai-compare", out = `${D}/answers-final.jsonl`, MAX = 280;
const llm = new ChainLlm({ specs: [SPEC], keys: { google: process.env.GOOGLE_API_KEY, vertex: { project: process.env.GOOGLE_VERTEX_PROJECT ?? "", location: process.env.GOOGLE_VERTEX_LOCATION || "global" } } });
const all: Msg[] = JSON.parse(readFileSync(`${D}/picked.json`, "utf8")).test;
const saved = new Map<string, any>(); if (existsSync(out)) for (const l of readFileSync(out, "utf8").split("\n").filter(Boolean)) { const r = JSON.parse(l); saved.set(r.key, r); }
const same = new Set(readFileSync(`${D}/answers-test.jsonl`, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l).key as string).filter((k) => /\/A\/5$/.test(k)).map((k) => k.split("/")[0]!)); // the same 10 repeated before
let calls = 0;
async function ask(key: string, go: () => Promise<any>) {
  if (saved.has(key)) return saved.get(key);
  for (let t = 1; ; t++) {
    if (++calls > MAX) throw new Error("call ceiling reached");
    const t0 = performance.now();
    try { const r = await go(); const row = { key, spec: SPEC, at: new Date().toISOString(), ms: Math.round(performance.now() - t0), ...r }; saved.set(key, row); appendFileSync(out, JSON.stringify(row) + "\n"); return row; }
    catch (e) { console.log(`${key} try ${t}: ${String((e as Error).message).slice(0, 160)}`); if (t === 3) throw e; await new Promise((ok) => setTimeout(ok, 5000)); }
  }
}
async function one(m: Msg, rep: number) {
  const rules = { scoring: rulesText(RULES[m.rules].scoring), writing: rulesText(RULES[m.rules].writing) };
  const r = await ask(`${m.id}/D/${rep}`, () => llm.extract(m as any, rules));
  const { reading } = checkReading(m, r.value);
  if (rep === 1 && !reading.isSpam) await ask(`${m.id}/Dw/${rep}`, () => llm.draft(factsOf(m.from.name?.trim() || reading.name?.trim() || null, reading), rules));
}
const list = [...all.map((m) => [m, 1] as const), ...all.filter((m) => same.has(m.id)).flatMap((m) => [2, 3, 4, 5].map((i) => [m, i] as const))];
await Promise.all([0, 1, 2, 3].map(async () => { for (let j; (j = list.shift()); ) await one(...j); }));
const rows = [...saved.values()]; const sum = (f: (r: any) => number) => rows.reduce((a, r) => a + f(r), 0);
const i = sum((r) => r.usage.inputTokens), o = sum((r) => r.usage.outputTokens);
console.log(`${rows.length} answers, ${calls} calls now, tokens ${i} + ${o}, about $${(i * 0.3e-6 + o * 2.5e-6).toFixed(3)}`);
