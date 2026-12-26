// Scores A, B and C against the answer key. Code compares; a blind judge's verdicts are read for need, timeline and drafts.
//   tsx experiments/ai-compare/score.ts pairs   writes the need/timeline pairs and the drafts for the blind judge
//   tsx experiments/ai-compare/score.ts report  the scorecard
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { checkReading, followupText, normCompany, normEmail, normName, tierOf, type LeadExtraction } from "@lr/core";
import { check, checkDraft, type Msg, type ReadOut } from "./proposal";
export const D = "load/out/ai-compare";
const json = (p: string) => JSON.parse(readFileSync(`${D}/${p}`, "utf8"));
export type Key = { isSpam: boolean; name: string | null; company: string | null; email: string | null; phone: string | null; need: string; budget: { amount: number; currency: string } | null; budgetAlso: number[]; timeline: string | null; tier: string; hard: number; note: string };
export const msgs: Msg[] = json("picked.json").test;
export const ans = new Map<string, any>(); for (const l of readFileSync(`${D}/answers-test.jsonl`, "utf8").split("\n").filter(Boolean)) { const r = JSON.parse(l); if (!r.failed || !ans.has(r.key)) ans.set(r.key, r); }
export type V = "A" | "B" | "C";
export type Out = { raw: LeadExtraction; x: LeadExtraction; review: { kind: string; note: string }[]; tier: string; drafts: string[]; held: string[][]; ms: number; inTok: number; outTok: number; reason: string };
export function outOf(m: Msg, v: V, rep = 1): Out | null {
  const r = ans.get(`${m.id}/${v}/${rep}`); if (!r?.value) return null;
  const w = v === "B" ? ans.get(`${m.id}/Bw/${rep}`) : null;
  const c = v === "A" ? (() => { const k = checkReading(m, r.value); return { reading: k.reading, review: k.review as { kind: string; note: string }[], tier: tierOf(k.reading) }; })() : check(m, r.value as ReadOut);
  const said: string[] = v === "B" ? w?.value?.messages ?? [] : c.review.some((n) => n.kind === "not-spam") ? [] : r.value.followups ?? [];
  const who = { displayName: c.reading.name ?? m.from.name ?? null, need: c.reading.need, suggestedReply: "" };
  const drafts = c.tier === "spam" ? [] : [1, 2, 3].map((n) => followupText(n, { ...who, followups: said }));
  return { raw: r.value, x: c.reading, review: c.review, tier: c.tier, drafts, held: v === "A" ? drafts.map(() => []) : drafts.map((d) => checkDraft(m, d)), reason: c.reading.reason,
    ms: r.ms + (w?.ms ?? 0), inTok: (r.usage?.inputTokens ?? 0) + (w?.usage?.inputTokens ?? 0), outTok: (r.usage?.outputTokens ?? 0) + (w?.usage?.outputTokens ?? 0) };
}
type Verdict = "right" | "missing" | "wrong";
const words = (a: string | null, b: string | null) => { const A = (a ?? "").split(" "), B = (b ?? "").split(" "); return A.every((w) => B.includes(w)) || B.every((w) => A.includes(w)); };
const digits = (s: string) => s.replace(/\D/g, "").replace(/^0+/, "");
export const FIELDS = ["name", "company", "email", "phone", "budget", "timeline", "need"] as const;
export type Field = (typeof FIELDS)[number];
const pairs: Record<string, string> = existsSync(`${D}/judge/pairs-verdicts.json`) ? json("judge/pairs-verdicts.json") : {};
export const pairId = (f: string, id: string, said: string) => `${f}|${id}|${said.toLowerCase().trim()}`;
const pairMap: Record<string, string> = existsSync(`${D}/pairs-map.json`) ? json("pairs-map.json") : {};
if (existsSync(`${D}/judge/final-pairs-verdicts.json`)) { Object.assign(pairs, json("judge/final-pairs-verdicts.json")); for (const [k, v] of Object.entries<string>(json("final-pairs-map.json"))) pairMap[k] ??= v; }
export function verdict(f: Field, m: Msg, k: Key, x: LeadExtraction): Verdict {
  const got = x[f] as any, want = k[f] as any;
  if (f === "name" && m.from.name && (!got || words(normName(got), normName(m.from.name)))) return "right"; // the channel already gave it
  if ((f === "email" || f === "phone") && !got && m.from[f]) return "right";
  if (got == null || got === "") return want == null || want === "" ? "right" : "missing";
  if (want == null || want === "") return "wrong";
  if (f === "name") return words(normName(got), normName(want)) ? "right" : "wrong";
  if (f === "company") return words(normCompany(got), normCompany(want)) ? "right" : "wrong";
  if (f === "email") return normEmail(got) === normEmail(want) ? "right" : "wrong";
  if (f === "phone") return digits(got).endsWith(digits(want).slice(-8)) ? "right" : "wrong";
  if (f === "budget") return [want.amount, ...(k.budgetAlso ?? [])].some((a) => Math.abs(a - got.amount) < 0.01) && got.currency.toUpperCase() === want.currency.toUpperCase() ? "right" : "wrong";
  if (String(got).toLowerCase().trim() === String(want).toLowerCase().trim()) return "right";
  const p = pairMap[pairId(f, m.id, got)]; if (!p || !pairs[p]) throw new Error(`no verdict for ${pairId(f, m.id, got)}`);
  return pairs[p] === "same" ? "right" : "wrong";
}
