// Prints the tuning answers after the checks, to adjust prompts and points before the test. Never point it at the test set.
import { readFileSync } from "node:fs";
import { check, checkDraft } from "./proposal";
const D = "load/out/ai-compare/"; const M = JSON.parse(readFileSync(D + "picked.json", "utf8")).tune;
const a = new Map<string, any>(readFileSync(D + "answers-tune.jsonl", "utf8").split("\n").filter(Boolean).map((l) => { const r = JSON.parse(l); return [r.key, r]; }));
for (const m of M) {
  const r = a.get(`${m.id}/B/1`); if (!r?.value) { console.log(m.id, "no answer", r?.failed ?? ""); continue; }
  const c = check(m, r.value), w = a.get(`${m.id}/Bw/1`)?.value?.messages ?? [];
  console.log(`\n${m.id} | ${m.body.replace(/\s+/g, " ").slice(0, 260)}\n   ${c.tier} ${c.reading.score}: ${c.points.join("; ")}\n   need: ${c.reading.need} | budget ${JSON.stringify(c.reading.budget)} "${r.value.evidence.budget}" | time ${c.reading.timeline} | co ${c.reading.company} | urg ${c.reading.urgency}`);
  if (c.review.length) console.log("   MARK", c.review.map((n) => n.note).join(" / "), "| need quote:", r.value.evidence.need);
  const h = w.flatMap((d: string) => checkDraft(m, d)); if (h.length) console.log("   HELD", h); if (process.argv[2]) console.log("   >", w.join("\n   > "));
}
