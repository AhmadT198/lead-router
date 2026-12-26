// The shared 20-lead suite. Posts fixtures/leads.json, in order, to one edition and checks what that edition did
// to the outside world (the mock HubSpot, Slack, Sheets and follow-up endpoints) against the fixtures' `expect`.
// Both editions are judged only by their side effects, so passing on both means they behave the same.
//
//   pnpm suite --target n8n|prod [--unit 30] [--out suite/out]
//
// Needs: the mocks (pnpm mocks), and the target running with FOLLOWUP_UNIT_SECONDS = --unit.
import { mkdirSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { SHEET_COLUMNS, signWhatsapp, toWire, type Channel } from "@lr/core";
import fixtures from "../fixtures/leads.json" with { type: "json" };

const { values: args } = parseArgs({
  options: {
    target: { type: "string", default: "prod" },
    unit: { type: "string", default: process.env.FOLLOWUP_UNIT_SECONDS ?? "30" },
    out: { type: "string", default: "suite/out" },
    mocks: { type: "string", default: process.env.MOCK_BASE_URL ?? "http://localhost:4010" },
    url: { type: "string" },
  },
});
const target = args.target as "n8n" | "prod";
const unit = Number(args.unit);
const MOCKS = args.mocks!;
// The sheet the target writes to: the local n8n has its own setting (LR_N8N_SHEET_ID in compose), so a real SHEET_ID
// in .env must not send the n8n run to watch a sheet n8n never writes.
const SHEET = `${(target === "n8n" ? process.env.LR_N8N_SHEET_ID : process.env.SHEET_ID) || "lead-router-mock"}!Leads`;
const SECRET = process.env.WHATSAPP_APP_SECRET ?? "local-only-whatsapp-secret-change-me";
const BASE = args.url ?? (target === "n8n" ? "http://localhost:5678/webhook/lr" : "http://localhost:3000/api/intake");
const runId = `s${Date.now().toString(36)}`;

type Stats = {
  hubspot: { contacts: Record<string, string>[]; deals: Record<string, string>[]; duplicateCreates: { contacts: unknown[]; deals: unknown[] }; maxPer10s: number; rejected429: number };
  slack: { messages: { text: string; metadata?: unknown }[] };
  sheets: Record<string, unknown[][]>;
  followups: { sent: number; byRecipient: Record<string, number>; messages: { text: string }[] };
};
const stats = async (): Promise<Stats> => (await fetch(`${MOCKS}/_stats`)).json() as Promise<Stats>;
const rows = async () => (await stats()).sheets[SHEET] ?? [];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor<T>(what: string, get: () => Promise<T>, ok: (v: T) => boolean, timeoutMs: number): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const v = await get();
    if (ok(v)) return v;
    if (Date.now() > until) throw new Error(`timed out waiting for ${what}`);
    await sleep(250);
  }
}

async function post(f: (typeof fixtures.leads)[number]) {
  const m = { ...f.message, channel: f.message.channel as Channel, externalId: `${runId}-${f.message.externalId}`, receivedAt: new Date().toISOString() };
  const body = JSON.stringify(toWire(m));
  const headers: Record<string, string> = { "content-type": "application/json", "x-lr-sandbox": runId };
  if (m.channel === "whatsapp") headers["x-hub-signature-256"] = signWhatsapp(body, SECRET);
  if (m.channel === "email" && process.env.INTAKE_TOKEN) headers.authorization = `Bearer ${process.env.INTAKE_TOKEN}`; // n8n ignores it
  const r = await fetch(`${BASE}/${m.channel}`, { method: "POST", headers, body });
  if (!r.ok) throw new Error(`${f.id}: ${m.channel} intake answered ${r.status} ${await r.text()}`);
}

const problems: string[] = [];
const check = (cond: boolean, msg: string) => { if (!cond) problems.push(msg); };

console.log(`suite: target=${target} url=${BASE} unit=${unit}s run=${runId}`);
await fetch(`${MOCKS}/_reset`, { method: "POST" });

// 1. Post in order; each new lead is done when its sheet row appears (the last step). A duplicate must add nothing.
for (const f of fixtures.leads) {
  const before = (await rows()).length;
  const t0 = Date.now();
  await post(f);
  if (f.expect.duplicate) {
    await sleep(1500);
    check((await rows()).length === before, `${f.id}: a duplicate produced a sheet row`);
    console.log(`  ${f.id} duplicate  ok`);
  } else {
    await waitFor(`${f.id}'s sheet row`, rows, (r) => r.length > before, 30_000);
    console.log(`  ${f.id} ${f.expect.tier?.padEnd(4)} ${Date.now() - t0} ms`);
  }
}

// 2. Wait for the follow-up sequences: the last #3 is due 5 units after its contact was created.
const fu = fixtures.totals.followups;
console.log(`waiting for follow-ups (up to ${5 * unit + 30} s)…`);
await waitFor("follow-ups", stats, (s) => s.followups.sent >= fu.sent, (5 * unit + 30) * 1000).catch((e) => problems.push(String(e.message)));
await sleep(Math.min(unit, 10) * 1000); // nothing more may arrive
const s = await stats();

// 3. Per-lead results, from the sheet (the run prefix stripped from lead ids).
const sheet = (s.sheets[SHEET] ?? []).map((r) => Object.fromEntries(SHEET_COLUMNS.map((c, i) => [c, r[i] ?? null])) as Record<string, unknown>);
const byLead = new Map(sheet.map((r) => [String(r.leadId).replace(`${runId}-`, ""), r]));
const result: Record<string, unknown> = {};
for (const f of fixtures.leads) {
  if (f.expect.duplicate) continue;
  const id = `${f.message.channel}:${f.message.externalId}`;
  const r = byLead.get(id);
  if (!r) { problems.push(`${f.id}: no sheet row`); continue; }
  const x = (f as { extraction: Record<string, unknown> & { budget: { amount: number; currency: string } | null } }).extraction;
  const e = f.expect as { contact: string | null; merged?: boolean; mergedBy?: string; tier: string };
  const got = {
    contactKey: r.contactKey || null, merged: String(r.merged) === "true", mergedBy: r.mergedBy || null, tier: r.tier,
    name: r.name || null, company: r.company || null, need: r.need, budgetAmount: r.budgetAmount === null || r.budgetAmount === "" ? null : Number(r.budgetAmount),
    budgetCurrency: r.budgetCurrency || null, timeline: r.timeline || null, urgency: r.urgency, language: r.language, score: Number(r.score), reason: r.reason,
  };
  const want = {
    contactKey: e.contact, merged: e.merged ?? false, mergedBy: e.mergedBy ?? null, tier: e.tier,
    name: x.name, company: x.company, need: x.need, budgetAmount: x.budget?.amount ?? null, budgetCurrency: x.budget?.currency ?? null,
    timeline: x.timeline, urgency: x.urgency, language: x.language, score: x.score, reason: x.reason,
  };
  for (const k of Object.keys(want) as (keyof typeof want)[]) {
    if (JSON.stringify(got[k]) !== JSON.stringify(want[k])) problems.push(`${f.id}.${k}: got ${JSON.stringify(got[k])}, want ${JSON.stringify(want[k])}`);
  }
  result[f.id] = got;
}

// 4. Totals and side effects.
const t = fixtures.totals;
check(sheet.length === t.sheetRows, `sheet rows: ${sheet.length}, want ${t.sheetRows}`);
check(s.hubspot.contacts.length === t.hubspotContacts, `HubSpot contacts: ${s.hubspot.contacts.length}, want ${t.hubspotContacts}`);
check(s.hubspot.deals.length === t.hubspotDeals, `HubSpot deals: ${s.hubspot.deals.length}, want ${t.hubspotDeals}`);
check(s.hubspot.duplicateCreates.contacts.length + s.hubspot.duplicateCreates.deals.length === 0, `HubSpot duplicate creates: ${JSON.stringify(s.hubspot.duplicateCreates)}`);
const contactKeys = s.hubspot.contacts.map((c) => c.lr_key).sort();
const wantKeys = [...new Set(fixtures.leads.map((f) => (f.expect as { contact?: string | null }).contact).filter(Boolean))].sort();
check(JSON.stringify(contactKeys) === JSON.stringify(wantKeys), `HubSpot contact keys: ${contactKeys.join(", ")}`);
check(s.slack.messages.length === t.slackAlerts, `Slack alerts: ${s.slack.messages.length}, want ${t.slackAlerts}`);
const wantFollowups = Object.fromEntries([...fu.runningContacts.map((k) => [k, 3]), ...fu.stoppedContacts.map((k) => [k, 1])].sort());
const gotFollowups = Object.fromEntries(Object.entries(s.followups.byRecipient).sort());
check(JSON.stringify(gotFollowups) === JSON.stringify(wantFollowups), `follow-ups by recipient: ${JSON.stringify(gotFollowups)}, want ${JSON.stringify(wantFollowups)}`);

// The mock signs the replies its second call writes, so a built-in text (that call skipped or failed) shows here.
const builtIn = s.followups.messages.filter((m) => !m.text.includes("(mock AI)")).length;
check(builtIn === 0, `${builtIn} of ${s.followups.sent} follow-ups were built-in texts, not written by the AI`);

const summary = {
  target, unit, leads: result,
  totals: {
    sheetRows: sheet.length, hubspotContacts: s.hubspot.contacts.length, hubspotDeals: s.hubspot.deals.length,
    hubspotDuplicateCreates: s.hubspot.duplicateCreates, slackAlerts: s.slack.messages.length, followupsByRecipient: gotFollowups,
    hubspotMaxPer10s: s.hubspot.maxPer10s, hubspot429: s.hubspot.rejected429,
  },
};
mkdirSync(args.out!, { recursive: true });
writeFileSync(`${args.out}/${target}.json`, JSON.stringify(summary, null, 2) + "\n");

if (problems.length) {
  console.error(`\nFAIL (${problems.length}):\n  ${problems.join("\n  ")}`);
  process.exit(1);
}
console.log(`\nPASS: ${Object.keys(result).length} leads, ${t.duplicates} duplicates ignored, ${s.hubspot.contacts.length} contacts, 0 duplicate creates, ${s.slack.messages.length} alerts, ${s.followups.sent} follow-ups. Written to ${args.out}/${target}.json`);
