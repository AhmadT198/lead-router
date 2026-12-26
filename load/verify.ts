// Checks a load run once it has settled, against what load/gen.ts said it must end with. Exits 1 on any breach.
//
//   tsx load/verify.ts --run <id> [--timeout 600] [--label "4 workers, burst + kill"]
//
// The brief's "done when": 0 lost, 0 duplicated, HubSpot never above 100 requests in 10 s. Concretely:
//   - stored messages = unique message ids sent (no loss at intake, resends stored once)
//   - every stored message became exactly one finished lead (no loss in the queue, even with a worker killed)
//   - contacts = distinct people (no duplicate contacts; cross-channel messages merged)
//   - the mock HubSpot created each contact and deal once, and its busiest rolling 10 s stayed <= 100
//   - Slack: at most one alert per lead, and one for every hot lead; one sheet row per lead; no dead letters
//   - follow-up #1 (due at once): one per contact, nobody gets it twice
// Afterwards the run's later follow-ups (day 2, 5) are marked stopped, so their timers do nothing when they fire.
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { BullMqQueue } from "@lr/adapters";
import { closeDb, db } from "@lr/db";

const { values: a } = parseArgs({
  options: { run: { type: "string" }, "cleanup-only": { type: "boolean", default: false }, timeout: { type: "string", default: "600" }, label: { type: "string", default: "" }, out: { type: "string", default: "load/out" } },
});
if (!a.run) throw new Error("--run is required");
const run = a.run;
const MOCKS = process.env.MOCK_BASE_URL ?? "http://localhost:4010";
const SHEET = `${process.env.SHEET_ID || "lead-router-mock"}!Leads`;
const expected = JSON.parse(readFileSync(`${a.out}/${run}/expected.json`, "utf8")) as { requests: number; uniqueMessages: number; contacts: number };
const k6 = (() => { try { return JSON.parse(readFileSync(`${a.out}/${run}/k6-summary.json`, "utf8")); } catch { return null; } })();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const where = { sandboxId: run };

/** Stops the run's later follow-ups and removes their delayed jobs, so nothing wakes up days later. */
async function cleanup() {
  const stopped = await db().followup.updateMany({ where: { ...where, state: "scheduled" }, data: { state: "stopped", stoppedReason: "load test run ended" } });
  const ids = await db().followup.findMany({ where: { ...where, state: "stopped" }, select: { id: true } });
  const q = new BullMqQueue({ redisUrl: process.env.REDIS_URL ?? "redis://localhost:6393", prefix: process.env.REDIS_PREFIX || "lr", attempts: 1 });
  let removed = 0;
  for (const f of ids) removed += await q.queue("send-followup").remove(`followup-${f.id}`);
  await q.close();
  console.log(`cleanup: stopped ${stopped.count} later follow-up(s), removed ${removed} delayed job(s)`);
}
if (a["cleanup-only"]) { await cleanup(); await closeDb(); process.exit(0); }

// ---- wait until nothing is left in flight ----
const t0 = Date.now();
let last = "";
for (;;) {
  const [pending, unsent, day0] = await Promise.all([
    db().inboundMessage.count({ where: { ...where, status: { in: ["queued", "processing"] } } }),
    db().outbox.count({ where: { ...where, kind: { in: ["crm", "slack", "sheet"] }, state: { in: ["queued", "sending"] } } }),
    db().followup.count({ where: { ...where, n: 1, state: "scheduled" } }),
  ]);
  const now = `waiting: ${pending} message(s) in flight, ${unsent} HubSpot, Slack or Sheet row(s) unsent, ${day0} first follow-up(s) unsent`;
  if (now !== last) { console.log(now); last = now; }
  if (pending === 0 && unsent === 0 && day0 === 0) break;
  if (Date.now() - t0 > Number(a.timeout) * 1000) { console.log("timed out waiting; checking what there is"); break; }
  await sleep(1000);
}

type Stats = {
  hubspot: { requests: number; rejected429: number; maxPer10s: number; contacts: unknown[]; deals: unknown[]; duplicateCreates: { contacts: unknown[]; deals: unknown[] } };
  slack: { messages: { metadata?: { event_payload?: { leadId?: string } } }[] };
  sheets: Record<string, unknown[][]>;
  followups: { sent: number; byRecipient: Record<string, number> };
};
const st = (await (await fetch(`${MOCKS}/_stats`)).json()) as Stats;
const mine = (leadId?: string) => !!leadId && leadId.split(":")[1]?.startsWith(`${run}-`);

const messages = await db().inboundMessage.count({ where });
const failed = await db().inboundMessage.count({ where: { ...where, status: "failed" } });
const leads = await db().lead.count({ where });
const finished = await db().lead.count({ where: { ...where, completedAt: { not: null } } });
const contacts = await db().contact.count({ where });
const synced = await db().contact.count({ where: { ...where, crmId: { not: null } } });
// Alerts go out for hot leads, and for leads a person should check (the AI's answer failed its check: core/safety.ts).
const hot = (await db().lead.findMany({ where, select: { tier: true, extracted: true } }))
  .filter((l) => l.tier === "hot" || ((l.extracted as { review?: unknown[] } | null)?.review ?? []).length > 0).length;
const first = await db().inboundMessage.findFirst({ where, orderBy: { createdAt: "asc" }, select: { createdAt: true } });
const dead = first ? await db().deadLetter.count({ where: { failedAt: { gte: first.createdAt } } }) : 0;
const perRecipient = Math.max(0, ...Object.values(st.followups.byRecipient)); // the mocks are reset at the start of each run
const slackIds = st.slack.messages.map((m) => m.metadata?.event_payload?.leadId).filter(mine);
const sheetIds = (st.sheets[SHEET] ?? []).map((r) => String(r[0])).filter(mine);
const [timing] = await db().$queryRaw<{ p50: number; p95: number; span: number }[]>`
  SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM l."completedAt" - m."createdAt")) AS p50,
         percentile_cont(0.95) WITHIN GROUP (ORDER BY extract(epoch FROM l."completedAt" - m."createdAt")) AS p95,
         extract(epoch FROM max(l."completedAt") - min(m."createdAt")) AS span
  FROM "Lead" l JOIN "InboundMessage" m ON m.id = l."messageId" WHERE m."sandboxId" = ${run} AND l."completedAt" IS NOT NULL`;

const checks: [string, boolean, string][] = [
  ["messages stored = unique messages sent", messages === expected.uniqueMessages, `${messages} / ${expected.uniqueMessages}`],
  ["no message failed", failed === 0, `${failed}`],
  ["one lead per message, all finished", leads === messages && finished === messages, `${finished} finished of ${leads} leads`],
  ["contacts = distinct people", contacts === expected.contacts, `${contacts} / ${expected.contacts}`],
  ["every contact synced to HubSpot", synced === contacts, `${synced} / ${contacts}`],
  ["HubSpot: no contact or deal created twice", !st.hubspot.duplicateCreates.contacts.length && !st.hubspot.duplicateCreates.deals.length,
    `${st.hubspot.duplicateCreates.contacts.length} contact, ${st.hubspot.duplicateCreates.deals.length} deal duplicates`],
  ["HubSpot: never more than 100 requests in 10 s", st.hubspot.maxPer10s <= 100, `peak ${st.hubspot.maxPer10s}`],
  ["Slack: at most one alert per lead", new Set(slackIds).size === slackIds.length, `${slackIds.length} alerts, ${new Set(slackIds).size} leads`],
  ["Slack: every hot lead, and every lead to check, alerted", new Set(slackIds).size === hot, `${new Set(slackIds).size} / ${hot}`],
  ["Sheets: one row per lead", sheetIds.length === leads && new Set(sheetIds).size === leads, `${sheetIds.length} rows / ${leads}`],
  ["no dead letters", dead === 0, `${dead}`],
  ["follow-up #1: one per contact, nobody twice", st.followups.sent === contacts && perRecipient <= 1, `${st.followups.sent} sent / ${contacts} contacts, most to one person ${perRecipient}`],
];
for (const [name, ok, detail] of checks) console.log(`${ok ? "ok  " : "FAIL"}  ${name}  (${detail})`);
const result = {
  run, label: a.label, pass: checks.every(([, ok]) => ok), requests: expected.requests, messages, contacts,
  intake: k6, e2e: { p50s: Number(timing?.p50 ?? NaN), p95s: Number(timing?.p95 ?? NaN), firstToLastS: Number(timing?.span ?? NaN) },
  hubspot: { requests: st.hubspot.requests, peakPer10s: st.hubspot.maxPer10s, rejected429: st.hubspot.rejected429 }, slackAlerts: slackIds.length, deadLetters: dead, followupsSent: st.followups.sent,
};
await cleanup();
writeFileSync(`${a.out}/${run}/result.json`, JSON.stringify(result, null, 2));
console.log(`${result.pass ? "PASS" : "FAIL"}: ${messages} messages -> ${contacts} contacts in ${result.e2e.firstToLastS.toFixed(1)} s, ` +
  `lead time p50 ${result.e2e.p50s.toFixed(2)} s / p95 ${result.e2e.p95s.toFixed(2)} s, HubSpot ${st.hubspot.requests} requests (peak ${st.hubspot.maxPer10s}/10 s, ${st.hubspot.rejected429} x 429)`);
await closeDb();
process.exit(result.pass ? 0 : 1);
