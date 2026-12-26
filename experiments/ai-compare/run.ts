// Runs the versions on the picked messages, one call at a time under the free limit, saving every raw answer at once.
//   tsx --env-file=.env experiments/ai-compare/run.ts tune|test [--per-minute 14]
// Resumable: an answer already saved is never asked again. Texts and answers stay in load/out/ai-compare (git-ignored).
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { ChainLlm } from "@lr/adapters";
import { rulesText } from "@lr/core";
import { check, factsOf, read, readAndDraft, SPEC, write, type Msg, type ReadOut } from "./proposal";
import { RULES } from "./rules";
const D = "load/out/ai-compare", mode = process.argv[2] as "tune" | "test";
if (mode !== "tune" && mode !== "test") throw new Error("say tune or test");
const perMin = Number(process.argv[process.argv.indexOf("--per-minute") + 1]) || 14;
const keys = { google: process.env.GOOGLE_API_KEY, vertex: { project: process.env.GOOGLE_VERTEX_PROJECT ?? "", location: process.env.GOOGLE_VERTEX_LOCATION || "global" } };
if (SPEC.startsWith("vertex:") ? !keys.vertex.project : !keys.google) throw new Error(`no key for ${SPEC}`);
const maxCalls = Number(process.argv[process.argv.indexOf("--max-calls") + 1]) || Infinity; let calls = 0; // a ceiling on what a billed run can spend
const out = `${D}/answers-${mode}.jsonl`;
const all: Msg[] = JSON.parse(readFileSync(`${D}/picked.json`, "utf8"))[mode];
const saved = new Map<string, any>(); if (existsSync(out)) for (const l of readFileSync(out, "utf8").split("\n").filter(Boolean)) { const r = JSON.parse(l); saved.set(r.key, r); }
const llm = new ChainLlm({ specs: [SPEC], keys });

type Job = { key: string; go: () => Promise<any> | null };
const need = (k: string) => { const r = saved.get(k); return r && !r.failed ? r : null; };
function jobs(m: Msg, rep: number, versions: string): Job[] {
  const k = (v: string) => `${m.id}/${v}/${rep}`; const out: Job[] = [];
  if (versions.includes("A")) out.push({ key: k("A"), go: async () => { const t0 = performance.now(); const r = await llm.extract(m as any, { scoring: rulesText(RULES[m.rules].scoring), writing: rulesText(RULES[m.rules].writing) }); return { value: r.value, usage: r.usage, ms: Math.round(performance.now() - t0) }; } });
  if (versions.includes("B")) out.push({ key: k("B"), go: () => read(m, keys) }, { key: k("Bw"), go: () => { const b = need(k("B")); if (!b) return null; const c = check(m, b.value as ReadOut); return c.reading.isSpam ? null : write(m.rules, factsOf(m, c), keys); } });
  if (versions === "R") out.push({ key: k("B"), go: () => read(m, keys) });
  if (versions.includes("C")) out.push({ key: k("C"), go: () => readAndDraft(m, keys) });
  return out;
}
// Mixed order: messages by a fixed shuffle, and which version goes first turns with each message.
const mix = [...all].sort((a, b) => h(a.id) - h(b.id)); function h(s: string) { let x = 7; for (const c of s + "lr") x = (x * 31 + c.charCodeAt(0) * 2654435761) % 4294967291; return x; }
const list: Job[] = [];
mix.forEach((m, i) => { const order = mode === "tune" ? (process.argv.includes("--read-only") ? "R" : "B") : ["ABC", "BCA", "CAB"][i % 3]!; const at = (j: Job) => order.indexOf(j.key.split("/")[1]![0]!); list.push(...jobs(m, 1, order).sort((a, b) => at(a) - at(b))); });
if (mode === "test") for (const m of [...mix.filter((m) => m.source === "N").slice(0, 4), ...mix.filter((m) => m.source === "U").slice(0, 4), ...mix.filter((m) => m.source === "F").slice(0, 2)]) for (let rep = 2; rep <= 5; rep++) list.push(...jobs(m, rep, "AB"));
// --part 1/4: only every fourth message, so parts can run side by side. One message's calls always stay in one part, in order.
const [part, parts] = (process.argv.includes("--part") ? process.argv[process.argv.indexOf("--part") + 1]! : "1/1").split("/").map(Number) as [number, number];
const place = new Map(mix.map((m, i) => [m.id, i % parts]));
let last = 0, done = 0, dayFull = 0;
for (const j of list) {
  if (place.get(j.key.split("/")[0]!) !== part - 1) continue;
  if (need(j.key)) { done++; continue; }
  for (let attempt = 1; ; attempt++) {
    await new Promise((ok) => setTimeout(ok, Math.max(0, last + 60_000 / perMin - Date.now())));
    const p = j.go(); if (!p) { done++; break; }
    if (++calls > maxCalls) { console.log(`STOP: ${maxCalls} calls made in this part. ${done} done; run again to carry on.`); process.exit(4); }
    last = Date.now();
    try { const r = await p; const row = { key: j.key, at: new Date().toISOString(), spec: SPEC, ...r }; saved.set(j.key, row); appendFileSync(out, JSON.stringify(row) + "\n"); done++; break; }
    catch (e) {
      const why = `${(e as Error).message} ${(e as { responseBody?: string }).responseBody ?? ""}`;
      const limited = /429|quota|\brate\b|RESOURCE_EXHAUSTED|overloaded|503|high demand/i.test(why);
      console.log(`${j.key} try ${attempt}: ${why.replace(/\s+/g, " ").slice(0, 260)}`);
      if (/PerDay/i.test(why)) dayFull++; 
      if (dayFull >= 2) { console.log(`STOP: the daily free limit is used up. ${done}/${list.length} done; run again to carry on.`); process.exit(3); }
      if (limited && attempt < 8) { await new Promise((ok) => setTimeout(ok, 30_000)); continue; }
      if (!limited && attempt < 3) continue; // an unusable answer: the app retries too, so count tries
      appendFileSync(out, JSON.stringify({ key: j.key, failed: why.slice(0, 200), limited }) + "\n"); break;
    }
  }
  if (done % 20 === 0) console.log(`${new Date().toISOString().slice(11, 19)} ${done}/${list.length}`);
}
console.log(`finished: ${done}/${list.length}`);
