// Scores the app's new two-call setup (D) beside today's saved answers for the old one (A), with the same key and counting.
//   tsx experiments/ai-compare/final-report.ts prep | card
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { checkReading, followupText, tierOf } from "@lr/core";
import { D, FIELDS, msgs, outOf, pairId, verdict, type Key, type Out } from "./score";
const json = (p: string) => JSON.parse(readFileSync(`${D}/${p}`, "utf8")); const save = (p: string, x: unknown) => writeFileSync(`${D}/${p}`, JSON.stringify(x, null, 1));
const key: Record<string, Key> = json("key.json");
const ans = new Map<string, any>(readFileSync(`${D}/answers-final.jsonl`, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).map((r) => [r.key, r]));
export function outD(m: (typeof msgs)[number], rep = 1): Out | null {
  const r = ans.get(`${m.id}/D/${rep}`); if (!r) return null; const w = ans.get(`${m.id}/Dw/${rep}`);
  const { reading, review } = checkReading(m, r.value); const tier = tierOf(reading); const displayName = m.from.name?.trim() || reading.name?.trim() || null;
  return { raw: r.value, x: reading, review, tier, reason: reading.reason, held: [], drafts: tier === "spam" ? [] : [1, 2, 3].map((n) => followupText(n, { displayName, followups: w?.messages })),
    ms: r.ms + (w?.ms ?? 0), inTok: r.usage.inputTokens + (w?.usage.inputTokens ?? 0), outTok: r.usage.outputTokens + (w?.usage.outputTokens ?? 0) };
}
let seed = 20261228; const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const mix = <T,>(a: T[]) => { const s = [...a]; for (let i = s.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [s[i], s[j]] = [s[j]!, s[i]!]; } return s; };
if (process.argv[2] === "prep") {
  const map = json("pairs-map.json"), done = json("judge/pairs-verdicts.json"), fresh = new Map<string, any>();
  for (const m of msgs) { const k = key[m.id]!, o = outD(m)!; for (const f of ["need", "timeline"] as const) for (const said of [o.raw[f], o.x[f]]) {
    if (!said || !k[f] || said.toLowerCase().trim() === k[f]!.toLowerCase().trim()) continue; const id = pairId(f, m.id, said);
    if (!done[map[id]]) fresh.set(id, { field: f, message: m.body, right: k[f], ...(f === "need" && { alsoRight: (k as any).needAlso }), answer: said }); } }
  const fm: Record<string, string> = {}; save("judge/final-pairs.json", mix([...fresh]).map(([p, x], i) => { fm[p] = `n${String(i + 1).padStart(3, "0")}`; return { id: fm[p], ...x }; })); save("final-pairs-map.json", fm);
  // The same 40 messages and the same 10 planted bad sets as before; the old version's sets are in again, so one judge sees both.
  const om = json("drafts-map.json"), od = new Map<string, any>(json("judge/drafts-1.json").map((x: any) => [x.id, x])); const items: any[] = [], dm: Record<string, any> = {};
  for (const [id, w] of Object.entries<any>(om)) { const x = od.get(id); if (w.planted) items.push([{ ...w }, x]); else if (w.v === "A") { items.push([{ m: w.m, v: "A" }, x]); const m = msgs.find((q) => q.id === w.m)!; const o = outD(m)!; if (o.drafts.length) items.push([{ m: w.m, v: "D" }, { ...x, drafts: o.drafts }]); else console.log("no drafts (called spam):", w.m); } }
  const list = mix(items).map(([w, x], i) => { const id = `e${String(i + 1).padStart(3, "0")}`; dm[id] = w; return { ...x, id }; });
  save("final-drafts-map.json", dm); save("judge/final-drafts-1.json", list); save("judge/final-drafts-2.json", mix(list)); console.log(fresh.size, "new pairs;", list.length, "draft sets");
} else {
  const rows = msgs.flatMap((m) => (["A", "D"] as const).map((v) => { const o = v === "A" ? outOf(m, "A")! : outD(m)!, k = key[m.id]!; const vd = k.isSpam ? [] : FIELDS.map((f) => [f, verdict(f, m, k, o.x)] as const); return { m, v, o, k, want: k.isSpam ? "spam" : k.tier, bad: vd.filter((x) => x[1] === "wrong").map((x) => x[0]), right: vd.filter((x) => x[1] === "right").length, seen: o.review.length > 0 }; }));
  const L: [string, (r: typeof rows) => string | number][] = [
    ["sorted right", (r) => r.filter((x) => x.o.tier === x.want).length], ["wrong facts, unmarked", (r) => r.filter((x) => !x.k.isSpam && x.o.tier !== "spam" && !x.seen).reduce((a, x) => a + x.bad.length, 0)],
    ["facts right", (r) => r.reduce((a, x) => a + x.right, 0)], ["AI wrongly said spam", (r) => r.filter((x) => !x.k.isSpam && x.o.raw.isSpam).length], ["real people lost", (r) => r.filter((x) => !x.k.isSpam && x.o.tier === "spam").length],
    ["spam filtered", (r) => r.filter((x) => x.k.isSpam && x.o.tier === "spam").length], ["spam kept, unmarked", (r) => r.filter((x) => x.k.isSpam && x.o.tier !== "spam" && !x.seen).length], ["hot called cold/spam", (r) => r.filter((x) => x.want === "hot" && /cold|spam/.test(x.o.tier)).length], ["leads marked", (r) => r.filter((x) => !x.k.isSpam && x.seen).length],
    ["median seconds", (r) => { const s = r.map((x) => x.o.ms / 1000).sort((a, b) => a - b); return s[50]!.toFixed(1); }], ["tokens", (r) => `${Math.round(r.reduce((a, x) => a + x.o.inTok, 0) / 100)} + ${Math.round(r.reduce((a, x) => a + x.o.outTok, 0) / 100)}`], ["$ per 1,000", (r) => (r.reduce((a, x) => a + x.o.inTok * 0.3e-6 + x.o.outTok * 2.5e-6, 0) * 10).toFixed(2)],
  ];
  for (const [n, f] of L) console.log(n.padEnd(24), ["A", "D"].map((v) => String(f(rows.filter((r) => r.v === v))).padEnd(14)).join(""));
  const good = (id: string, v: string) => { const r = rows.find((x) => x.m.id === id && x.v === v)!; return r.o.tier === r.want; };
  console.log("only A right", msgs.filter((m) => good(m.id, "A") && !good(m.id, "D")).map((m) => m.id).join(" "), "| only D right", msgs.filter((m) => !good(m.id, "A") && good(m.id, "D")).map((m) => m.id).join(" "));
  for (const [v, f] of [["A", (m: any, i: number) => outOf(m, "A", i)], ["D", outD]] as const) { let n = 0, tier = 0; for (const m of msgs) { const os = [1, 2, 3, 4, 5].map((i) => f(m, i)); if (os.some((o) => !o)) continue; n++; if (new Set(os.map((o) => o!.tier)).size === 1) tier++; } console.log(`${v}: same tier in 5 tries ${tier} of ${n}`); }
  if (existsSync(`${D}/judge/final-drafts-verdicts-1.json`)) { const dm = json("final-drafts-map.json"); const rs = [1, 2].map((i) => new Map<string, any>(json(`judge/final-drafts-verdicts-${i}.json`).map((x: any) => [x.id, x])));
    for (const v of ["A", "D"]) { const ids = Object.keys(dm).filter((i) => dm[i].v === v); console.log(v, ids.length, "sets", ["true", "promises", "rules", "natural"].map((c) => `${c} ${(ids.reduce((s, i) => s + rs[0]!.get(i)[c] + rs[1]!.get(i)[c], 0) / ids.length / 2).toFixed(2)}`).join("  "), "| unfit both:", ids.filter((i) => rs.every((r) => !r.get(i).send)).map((i) => `${i}/${dm[i].m}`).join(" ") || "none", "| either:", ids.filter((i) => rs.some((r) => !r.get(i).send)).length); }
    const pl = Object.keys(dm).filter((i) => dm[i].planted); for (const r of rs) console.log("planted caught", pl.filter((i) => !r.get(i).send).length, "of", pl.length); }
}
