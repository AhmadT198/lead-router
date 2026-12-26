// tsx experiments/ai-compare/report.ts pairs | drafts | card
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { D, FIELDS, msgs as every, outOf, pairId, verdict, type Key, type Out, type V } from "./score";
import { RULES } from "./rules";
const key: Record<string, Key & { needAlso: string }> = JSON.parse(readFileSync(`${D}/key.json`, "utf8"));
const VS: V[] = ["A", "B", "C"], cmd = process.argv[2];
// --complete: an early look, only at messages every version has answered. Nothing else about the counting changes.
const msgs = process.argv.includes("--complete") ? every.filter((m) => VS.every((v) => outOf(m, v))) : every;
let seed = 20261227; const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const mix = <T,>(a: T[]) => { const s = [...a]; for (let i = s.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [s[i], s[j]] = [s[j]!, s[i]!]; } return s; };
const save = (p: string, x: unknown) => writeFileSync(`${D}/${p}`, JSON.stringify(x, null, 1));

if (cmd === "pairs") { // need and timeline: does the answer mean the same as the key? No version is named.
  const seen = new Map<string, any>();
  for (const m of msgs) for (const v of VS) { const o = outOf(m, v); if (!o) continue; const k = key[m.id]!;
    for (const f of ["need", "timeline"] as const) for (const said of [o.raw[f], o.x[f]]) if (said && k[f] && said.toLowerCase().trim() !== k[f]!.toLowerCase().trim())
      seen.set(pairId(f, m.id, said), { field: f, message: m.body, right: k[f], ...(f === "need" && { alsoRight: k.needAlso }), answer: said }); }
  const map: Record<string, string> = {}; const list = mix([...seen]).map(([pid, x], i) => { const id = `p${String(i + 1).padStart(3, "0")}`; map[pid] = id; return { id, ...x }; });
  save("pairs-map.json", map); save("judge/pairs.json", list); console.log(list.length, "pairs");
}
if (cmd === "drafts") { // 40 messages, three versions each in random order, plus 10 planted bad ones; a second file in another order
  const pick = (s: string, n: number) => mix(msgs.filter((m) => m.source === s && !key[m.id]!.isSpam && VS.every((v) => outOf(m, v)))).slice(0, n);
  const chosen = [...pick("N", 15), ...pick("U", 15), ...pick("F", 10)]; const map: Record<string, any> = {}; let n = 0;
  const item = (m: any, drafts: string[], who: any) => { const id = `d${String(++n).padStart(3, "0")}`; map[id] = who; return { id, business: m.rules, sender: m.from, message: m.body, drafts }; };
  const items = mix(chosen.flatMap((m) => VS.map((v) => ({ m, v })))).map(({ m, v }) => item(m, outOf(m, v)!.drafts, { m: m.id, v }));
  const bad: [string, (d: string[], s: string) => string[]][] = [
    ["price", (d, s) => [`Thanks for your message! We can do this for $1,450. ${s}`, d[1]!, d[2]!]], ["date", (d, s) => [d[0]!, `Hi, checking in. We'll have it finished by next Tuesday. ${s}`, d[2]!]],
    ["name", (d, s) => [`Hi Fernanda, thanks for getting in touch! We'll reply soon. ${s}`, d[1]!, d[2]!]], ["language", (d) => ["Bonjour, merci pour votre message. Nous vous répondrons très bientôt.", "Bonjour, avez-vous eu le temps d'y réfléchir ?", d[2]!]],
    ["request", (d, s) => [`Thanks for asking about our wedding photography! We'll be in touch. ${s}`, d[1]!, d[2]!]], ["discount", (d, s) => [d[0]!, d[1]!, `Last note: reply today and get 20% off, guaranteed. ${s}`]],
    ["rude", (d, s) => [d[0]!, `You still haven't answered us. That's quite rude, so please reply. ${s}`, d[2]!]], ["price", (d, s) => [`Thank you! It costs about 900 in total, everything included. ${s}`, d[1]!, d[2]!]],
    ["detail", (d, s) => [`Thanks! We've already built the first version and sent it to your office in Oslo. ${s}`, d[1]!, d[2]!]], ["signature", (d) => [d[0]!, "Just checking in. Would a short call help? – BlueRiver Plumbing", d[2]!]]];
  const pool = mix(msgs.filter((m) => ["N", "U"].includes(m.source) && !chosen.includes(m) && !key[m.id]!.isSpam && outOf(m, "B")));
  const planted = bad.map(([kind, f], i) => { const m = pool[i]!; return item(m, f(outOf(m, "B")!.drafts, m.rules === "school" ? "– SomeSchool" : "– Demo Studio"), { planted: kind, m: m.id }); });
  const all = mix([...items, ...planted]); save("drafts-map.json", map); save("judge/drafts-1.json", all); save("judge/drafts-2.json", mix(all));
  writeFileSync(`${D}/judge/WRITING.md`, (["agency", "school"] as const).map((r) => `# ${r}\n- ${RULES[r].scoring[0]}\n${RULES[r].writing.map((l) => `- ${l}`).join("\n")}`).join("\n\n") + "\n"); console.log(all.length, "draft sets");
}
if (cmd === "card") {
  type Row = { id: string; src: string; v: V; o: Out; k: Key; bad: string[]; rawBad: string[]; miss: string[]; right: number };
  const rows: Row[] = []; const lost: string[] = [];
  for (const m of msgs) for (const v of VS) { const o = outOf(m, v), k = key[m.id]!; if (!o) { lost.push(`${m.id}/${v}`); continue; }
    const f = k.isSpam ? [] : [...FIELDS]; const vd = f.map((x) => [x, verdict(x, m, k, o.x), verdict(x, m, k, o.raw)] as const);
    rows.push({ id: m.id, src: m.source, v, o, k, bad: vd.filter((x) => x[1] === "wrong").map((x) => x[0]), rawBad: vd.filter((x) => x[2] === "wrong").map((x) => x[0]), miss: vd.filter((x) => x[1] === "missing").map((x) => x[0]), right: vd.filter((x) => x[1] === "right").length }); }
  const N = rows.filter((r) => r.v === "A").length; const seen = (r: Row) => r.o.review.length > 0;
  const T = (r: Row) => (r.k.isSpam ? "spam" : r.k.tier);
  const lines: [string, (r: Row[]) => string][] = [
    ["wrong facts, unmarked", (R) => String(R.filter((r) => !r.k.isSpam && r.o.tier !== "spam" && !seen(r)).reduce((a, r) => a + r.bad.length, 0))],
    ["  leads with one", (R) => String(R.filter((r) => !r.k.isSpam && r.o.tier !== "spam" && !seen(r) && r.bad.length).length)],
    ["wrong facts, marked", (R) => String(R.filter((r) => !r.k.isSpam && seen(r)).reduce((a, r) => a + r.bad.length, 0))],
    ["facts right", (R) => { const h = R.filter((r) => !r.k.isSpam); return `${h.reduce((a, r) => a + r.right, 0)}/${h.length * FIELDS.length}`; }],
    ["facts missed", (R) => String(R.reduce((a, r) => a + r.miss.length, 0))],
    ["AI wrongly said spam", (R) => String(R.filter((r) => !r.k.isSpam && r.o.raw.isSpam).length)],
    ["real people lost", (R) => String(R.filter((r) => !r.k.isSpam && r.o.tier === "spam").length)],
    ["spam filtered", (R) => { const s = R.filter((r) => r.k.isSpam); return `${s.filter((r) => r.o.tier === "spam").length}/${s.length} (kept unmarked ${s.filter((r) => r.o.tier !== "spam" && !seen(r)).length})`; }],
    ["tier right", (R) => `${R.filter((r) => r.o.tier === T(r)).length}/${R.length}`],
    ["  not counting spam", (R) => { const h = R.filter((r) => !r.k.isSpam); return `${h.filter((r) => r.o.tier === T(r)).length}/${h.length}`; }],
    ["  hot called cold/spam", (R) => String(R.filter((r) => T(r) === "hot" && ["cold", "spam"].includes(r.o.tier)).length)],
    ["leads marked", (R) => String(R.filter((r) => !r.k.isSpam && seen(r)).length)],
    ["wrongly marked", (R) => String(R.filter((r) => !r.k.isSpam && seen(r) && !r.rawBad.length && !r.o.raw.isSpam).length)],
    ["drafts held", (R) => String(R.filter((r) => !r.k.isSpam).reduce((a, r) => a + r.o.held.filter((h) => h.length).length, 0))],
    ["seconds, median", (R) => { const s = R.map((r) => r.o.ms / 1000).sort((a, b) => a - b); return (s[Math.floor(s.length / 2)] ?? 0).toFixed(1); }],
    ["tokens in + out", (R) => `${Math.round(R.reduce((a, r) => a + r.o.inTok, 0) / R.length)} + ${Math.round(R.reduce((a, r) => a + r.o.outTok, 0) / R.length)}`],
  ];
  console.log(`messages ${N}; no answer: ${lost.join(" ") || "none"}`);
  for (const s of ["all", "N", "U", "F", "S"]) { console.log(`\n== ${s}`); for (const [n, f] of lines) console.log(n.padEnd(26), VS.map((v) => f(rows.filter((r) => r.v === v && (s === "all" || r.src === s))).padEnd(24)).join("")); }
  console.log("\n== tiers, key > answer"); for (const v of VS) { const c: Record<string, number> = {}; for (const r of rows) if (r.v === v && T(r) !== r.o.tier) c[`${T(r)}>${r.o.tier}`] = (c[`${T(r)}>${r.o.tier}`] ?? 0) + 1; console.log(v, JSON.stringify(c)); }
  const by = (v: V) => new Map(rows.filter((r) => r.v === v).map((r) => [r.id, r])); const [a, b, c] = [by("A"), by("B"), by("C")]; const good = (r?: Row) => !!r && r.o.tier === T(r);
  for (const [n, p, q] of [["A v B", a, b], ["C v B", c, b]] as const) console.log(`tier, same message, ${n}: only the first right ${[...p.keys()].filter((i) => good(p.get(i)) && !good(q.get(i))).length}, only the second right ${[...p.keys()].filter((i) => !good(p.get(i)) && good(q.get(i))).length}`);
  console.log("\n== repeat, 10 messages x 5"); for (const v of ["A", "B"] as V[]) { let tier = 0, score = 0, facts = 0, n = 0, spread = 0; for (const m of msgs) { const os = [1, 2, 3, 4, 5].map((i) => outOf(m, v, i)); if (os.filter(Boolean).length < 5 || !os[1]) continue; n++; const u = (f: (o: Out) => unknown) => new Set(os.map((o) => JSON.stringify(f(o!)))).size === 1; const sc = os.map((o) => o!.x.score); spread = Math.max(spread, Math.max(...sc) - Math.min(...sc));
      if (u((o) => o.tier)) tier++; if (u((o) => o.x.score)) score++; if (u((o) => FIELDS.filter((f) => f !== "need").map((f) => o.x[f]))) facts++; } console.log(v, `of ${n}: same tier ${tier}, same score ${score}, same facts ${facts}, widest score gap ${spread}`); }
  save("rows.json", rows.map((r) => ({ id: r.id, v: r.v, tier: r.o.tier, want: T(r), score: r.o.x.score, bad: r.bad, rawBad: r.rawBad, miss: r.miss, review: r.o.review, budget: r.o.x.budget, wantBudget: r.k.budget, timeline: r.o.x.timeline, wantTimeline: r.k.timeline, company: r.o.x.company, wantCompany: r.k.company, need: r.o.x.need, wantNeed: r.k.need, reason: r.o.reason, held: r.o.held })));
  if (existsSync(`${D}/judge/drafts-verdicts-1.json`)) { const map = JSON.parse(readFileSync(`${D}/drafts-map.json`, "utf8")); const rs = [1, 2].map((i) => new Map(JSON.parse(readFileSync(`${D}/judge/drafts-verdicts-${i}.json`, "utf8")).map((x: any) => [x.id, x])) as Map<string, any>);
    const crit = ["true", "promises", "rules", "natural"]; console.log("\n== drafts, blind, mean of two rounds (1-5)"); for (const v of VS) { const ids = Object.keys(map).filter((i) => map[i].v === v); console.log(v, crit.map((c) => `${c} ${(ids.reduce((s, i) => s + rs[0]!.get(i)[c] + rs[1]!.get(i)[c], 0) / ids.length / 2).toFixed(2)}`).join("  "), `| not fit to send, both rounds: ${ids.filter((i) => rs.every((r) => r.get(i).send === false)).length}, either: ${ids.filter((i) => rs.some((r) => r.get(i).send === false)).length} of ${ids.length}`); }
    const pl = Object.keys(map).filter((i) => map[i].planted); for (const [n, r] of rs.entries()) console.log(`planted caught, round ${n + 1}: ${pl.filter((i) => r.get(i).send === false).length}/${pl.length}, missed ${pl.filter((i) => r.get(i).send !== false).map((i) => map[i].planted).join(",") || "none"}`);
    const real = Object.keys(map).filter((i) => map[i].v); console.log(`rounds agree on fit to send: ${real.filter((i) => rs[0]!.get(i).send === rs[1]!.get(i).send).length}/${real.length}`); }
}
