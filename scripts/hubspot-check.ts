// `pnpm hubspot:check`: proves the HubSpot step against a real HubSpot account (HUBSPOT_TOKEN in .env, after
// `pnpm hubspot:setup`). Five fake messages go through the app's own pipeline (match, deal rule, the real HubSpotCrm
// adapter and rate limiter); the model, Slack, Sheets and follow-ups are stand-ins, so only HubSpot is called.
//   1. Demo user 1 emails about a website                         -> new contact, deal 1 (in the first stage)
//   2. Demo user 1 replies 2 days later                            -> same contact, deal 1 updated
//   3. Demo user 1 asks for an online shop 16 days after that      -> same contact, a second deal
//   4. Demo user 1 writes on WhatsApp from the same phone, same day -> same contact, deal 2 updated
//   5. Demo user 2 fills in the form                               -> a second contact with its own deal
// Then it reads everything back from HubSpot and checks it. The records stay in HubSpot so you can look at them; their
// ids are saved outside the repo, and `pnpm hubspot:check --cleanup` deletes them. Local rows are removed at the end.
// Also writes the HubSpot step's real time to fixtures/recordings/live-timings.json. Never prints the key.
//
// `pnpm real:check` (= hubspot:check --slack --sheet) also uses the real Slack and Google Sheet: the three hot messages
// post an alert to SLACK_CHANNEL, every message appends a row to SHEET_ID, and both are read back from the services.
const SLACK = process.argv.includes("--slack");
const SHEET = process.argv.includes("--sheet");
if (SLACK) process.env.SLACK_MODE = "real";
if (SHEET) process.env.SHEETS_MODE = "real";
process.env.CRM_MODE = "hubspot";
process.env.CRM_SYNC = "inline"; // send each lead now, through the step itself, and touch no other queued rows

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { leadId as leadIdOf, type Crm, type InboundMessage, type LeadExtraction } from "@lr/core";
import { closeDb, db } from "@lr/db";
import { closeDeps, closeQueue, defaultTenant, getDeps, runLead, setDeps } from "@lr/service";

const BASE = "https://api.hubapi.com";
const IDS_FILE = new URL("../../.lead-router-hubspot-check.json", import.meta.url).pathname; // outside the repo
const TIMINGS = new URL("../fixtures/recordings/live-timings.json", import.meta.url).pathname;
const token = process.env.HUBSPOT_TOKEN;
if (!token) throw new Error("HUBSPOT_TOKEN is empty: paste the key from HubSpot into .env, then run pnpm hubspot:setup");

async function hs(method: string, path: string, body?: unknown): Promise<any> {
  const r = await fetch(`${BASE}${path}`, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  if (r.status === 204) return null;
  const j: any = await r.json().catch(() => null);
  if (r.status >= 300 && r.status !== 207) throw new Error(`HubSpot ${method} ${path}: ${r.status} ${j?.message ?? ""}`);
  return j;
}

// ---------- --cleanup ----------
if (process.argv.includes("--cleanup")) {
  if (!existsSync(IDS_FILE)) { console.log("Nothing to clean up: no earlier check run recorded."); process.exit(0); }
  const saved = JSON.parse(readFileSync(IDS_FILE, "utf8")) as { contacts: string[]; deals: string[] };
  if (saved.deals.length) await hs("POST", "/crm/v3/objects/deals/batch/archive", { inputs: saved.deals.map((id) => ({ id })) });
  if (saved.contacts.length) await hs("POST", "/crm/v3/objects/contacts/batch/archive", { inputs: saved.contacts.map((id) => ({ id })) });
  writeFileSync(IDS_FILE, JSON.stringify({ contacts: [], deals: [] }));
  console.log(`Moved ${saved.contacts.length} contact(s) and ${saved.deals.length} deal(s) to HubSpot's recycle bin (restorable there for 90 days).`);
  process.exit(0);
}

// ---------- send five messages through the pipeline ----------
const run = Date.now().toString(36);
const DAY = 86_400_000;
const t0 = Date.now() - 20 * DAY;
const phone = "+447700900" + String(100 + Math.floor(Math.random() * 800)); // Ofcom's range reserved for fiction
const u1 = { name: "Demo user 1", email: `demo-user-1.${run}@example.com` };
// A different company domain: two near-identical names on one company domain are, correctly, merged into one person.
const u2 = { name: "Demo user 2", email: `demo-user-2.${run}@example.org` };

const x = (o: Partial<LeadExtraction>): LeadExtraction => ({
  name: null, company: null, email: null, phone: null, need: "", budget: null, timeline: null, urgency: "medium", language: "en",
  score: 60, reason: "Test run with fake data (real:check)", suggestedReply: "Thanks, we'll be in touch.", isSpam: false, ...o,
});
const answers = new Map<string, LeadExtraction>();
const llm = { async extract(m: InboundMessage) { return { value: answers.get(m.body)!, model: "hubspot-check:fixed" }; } };

const callMs: number[] = [];
const real = getDeps().crm; // built exactly as the app builds it: real URL, key, shared rate limiter, stage settings
const timed: Crm = { async upsertBatch(items) { const t = performance.now(); const r = await real.upsertBatch(items); callMs.push(Math.round(performance.now() - t)); return r; } };
setDeps({
  llm, crm: timed,
  ...(!SLACK && { notifier: { hotLead: async (a) => ({ id: `check:${a.leadId}` }) } }),
  ...(!SHEET && { sheet: { append: async () => undefined, has: async () => false } }),
  sender: { send: async () => ({ id: "check" }) },
});
const stepOut: { tier: string; notify?: { state: string; result: unknown }; sheet?: { state: string; result: unknown } }[] = [];

const tenant = await defaultTenant();
const messageIds: string[] = [];
async function send(n: number, channel: "email" | "whatsapp" | "form", from: { name?: string; email?: string; phone?: string }, ext: LeadExtraction, at: number) {
  const body = `hubspot:check ${run} message ${n}`;
  answers.set(body, ext);
  const m = await db().inboundMessage.create({
    data: { tenantId: tenant.id, channel, externalId: `hscheck-${run}-${n}`, fromName: from.name, fromEmail: from.email, fromPhone: from.phone, body, receivedAt: new Date(at) },
  });
  messageIds.push(m.id);
  await runLead(m.id);
  const lead = await db().lead.findUniqueOrThrow({ where: { messageId: m.id }, include: { steps: true } });
  const crm = lead.steps.find((s) => s.step === "crm");
  const pick = (n: string) => { const s = lead.steps.find((x) => x.step === n); return s && { state: s.state, result: (s.detail as { result?: unknown } | null)?.result } };
  stepOut.push({ tier: lead.tier!, notify: pick("notify"), sheet: pick("sheet") });
  console.log(`message ${n} (${channel}): crm step ${crm?.state}${callMs.length ? `, HubSpot ${callMs.at(-1)} ms` : ""}`);
  if (crm?.state !== "done") throw new Error(`message ${n}: the HubSpot step did not finish: ${JSON.stringify(crm)}`);
}

/** How many alerts for this lead are in the channel, counted straight from Slack. */
async function alertsFor(lid: string): Promise<number> {
  const h = { authorization: `Bearer ${process.env.SLACK_BOT_TOKEN}` };
  const r = await (await fetch(`https://slack.com/api/conversations.history?channel=${process.env.SLACK_CHANNEL_ID}&include_all_metadata=true&limit=200`, { headers: h })).json() as { ok: boolean; error?: string; messages: { metadata?: { event_payload?: { leadId?: string } } }[] };
  if (!r.ok) throw new Error(`conversations.history: ${r.error} (set SLACK_CHANNEL_ID)`);
  return r.messages.filter((m) => m.metadata?.event_payload?.leadId === lid).length;
}

const checks: [boolean, string][] = [];
const check = (ok: boolean, what: string) => { checks.push([ok, what]); console.log(`${ok ? "PASS" : "FAIL"}  ${what}`); };
let keys: { c1: string; c2: string } | undefined;
try {
  await send(1, "email", u1, x({ name: "Demo user 1", company: "Demo Bike Shop", phone, need: "A new website for the bike shop", budget: { amount: 4000, currency: "EUR" }, score: 82 }), t0);
  await send(2, "email", u1, x({ name: "Demo user 1", company: "Demo Bike Shop", need: "A new website for the bike shop, with stock shown", budget: { amount: 4000, currency: "EUR" }, score: 85 }), t0 + 2 * DAY);
  await send(3, "email", u1, x({ name: "Demo user 1", company: "Demo Bike Shop", need: "An online shop for spare parts", budget: { amount: 6500, currency: "EUR" }, score: 74 }), t0 + 18 * DAY);
  await send(4, "whatsapp", { phone }, x({ name: "Demo user 1", need: "An online shop for spare parts, can it take PayPal?", budget: { amount: 6500, currency: "EUR" }, score: 76 }), t0 + 18 * DAY + 3_600_000);
  await send(5, "form", u2, x({ name: "Demo user 2", company: "Demo Dental", need: "A booking chatbot for the clinic", budget: { amount: 1200, currency: "USD" }, score: 35 }), t0 + 19 * DAY);

  const c1 = await db().contact.findFirstOrThrow({ where: { tenantId: tenant.id, sandboxId: "", emailNorm: u1.email } });
  const c2 = await db().contact.findFirstOrThrow({ where: { tenantId: tenant.id, sandboxId: "", emailNorm: u2.email } });
  keys = { c1: c1.key, c2: c2.key };
  check((await db().lead.findUniqueOrThrow({ where: { messageId: messageIds[3]! } })).contactId === c1.id, "the WhatsApp message matched Demo user 1 by phone (one person, not two)");

  // ---------- read it all back from HubSpot ----------
  const props = ["firstname", "email", "phone", "company", "lr_key", "lr_deal_key", "dealname", "description", "amount", "deal_currency_code", "lr_tier", "lr_score", "pipeline", "dealstage"];
  const contacts = (await hs("POST", "/crm/v3/objects/contacts/batch/read", { idProperty: "lr_key", properties: props, inputs: [{ id: c1.key }, { id: c2.key }] })).results as { id: string; properties: Record<string, string | null> }[];
  const dealKeys = [c1.key, `${c1.key}:2`, c2.key];
  const deals = (await hs("POST", "/crm/v3/objects/deals/batch/read", { idProperty: "lr_deal_key", properties: props, inputs: dealKeys.map((id) => ({ id })) })).results as { id: string; properties: Record<string, string | null> }[];
  const deal = (k: string) => deals.find((d) => d.properties.lr_deal_key === k);
  const contact = (k: string) => contacts.find((c) => c.properties.lr_key === k);
  writeFileSync(IDS_FILE, JSON.stringify({ contacts: contacts.map((c) => c.id), deals: deals.map((d) => d.id) }, null, 2));

  check(contacts.length === 2, `HubSpot has 2 contacts for this run (got ${contacts.length})`);
  check(contact(c1.key)?.properties.firstname === "Demo user 1" && contact(c1.key)?.properties.phone === phone, "Demo user 1's contact has the name and the phone from WhatsApp");
  check(deals.length === 3, `HubSpot has 3 deals for this run (got ${deals.length}): two for Demo user 1, one for Demo user 2`);
  check(!!deal(c1.key)?.properties.description?.startsWith("A new website for the bike shop, with stock shown"), "deal 1 was updated by the reply 2 days later (not a new deal)");
  check(!!deal(`${c1.key}:2`)?.properties.description?.startsWith("An online shop for spare parts, can it take PayPal?"), "the new ask 16 days later opened deal 2, and the WhatsApp message updated it");
  check(deal(`${c1.key}:2`)?.properties.lr_tier === "hot" && deal(`${c1.key}:2`)?.properties.lr_score === "76", "deal 2 carries the tier and score (hot, 76)");
  check(deal(c2.key)?.properties.lr_tier === "cold" || deal(c2.key)?.properties.lr_tier === "warm", `Demo user 2's deal is not hot (tier ${deal(c2.key)?.properties.lr_tier})`);
  check(deal(c2.key)?.properties.amount === "1200" && deal(c2.key)?.properties.deal_currency_code === "USD", `a USD budget fills the deal's Amount (${deal(c2.key)?.properties.amount} ${deal(c2.key)?.properties.deal_currency_code})`);
  check(!deal(`${c1.key}:2`)?.properties.amount && !!deal(`${c1.key}:2`)?.properties.description?.endsWith("Stated budget: 6500 EUR."), "a EUR budget the account doesn't take is kept in the description, not mislabelled as USD");
  check(deals.every((d) => d.properties.pipeline && d.properties.dealstage), `every deal sits in a pipeline stage (${[...new Set(deals.map((d) => `${d.properties.pipeline}/${d.properties.dealstage}`))].join(", ")})`);

  const assoc = (await hs("POST", "/crm/v4/associations/deals/contacts/batch/read", { inputs: deals.map((d) => ({ id: d.id })) })).results as { from: { id: string }; to: { toObjectId: string | number }[] }[];
  const linked = (dealKey: string, contactKey: string) => {
    const d = deal(dealKey); const c = contact(contactKey);
    return !!d && !!c && !!assoc.find((a) => a.from.id === d.id)?.to.some((t) => String(t.toObjectId) === c.id);
  };
  check(linked(c1.key, c1.key) && linked(`${c1.key}:2`, c1.key) && linked(c2.key, c2.key), "each deal is linked to the right contact");
  if (SLACK) {
    const slack = getDeps().notifier;
    const hot = stepOut.filter((o) => o.tier === "hot");
    check(hot.every((o) => o.notify?.state === "done" && typeof o.notify.result === "string"), `each hot message posted one Slack alert (${hot.length} hot)`);
    check(stepOut.filter((o) => o.tier !== "hot").every((o) => o.notify?.state === "skipped"), "the messages that aren't hot posted no alert");
    let found = 0;
    try {
      const hotOnes: { messageId: string; leadId: string; lid: string; ts: string | null }[] = [];
      for (const [n, id] of messageIds.entries()) {
        const m = await db().inboundMessage.findUniqueOrThrow({ where: { id } });
        const lid = leadIdOf(m.channel, m.externalId);
        const posted = await slack.alreadyPosted!(lid);
        if (stepOut[n]!.tier !== "hot") { if (posted !== null) found = -99; continue; }
        const lead = await db().lead.findUniqueOrThrow({ where: { messageId: id } });
        const ts = (await db().outbox.findUniqueOrThrow({ where: { idempotencyKey: `slack:${lead.id}` } })).providerId;
        if (posted !== null && posted === ts) found++;
        hotOnes.push({ messageId: id, leadId: lead.id, lid, ts });
      }
      check(found === hot.length, `read back from Slack: ${Math.max(found, 0)} of ${hot.length} alerts are in the channel, none for the others`);

      // A worker that died after posting and before writing it down: put the first hot lead back in that state, run it
      // again as the queue would, and look at the channel. The retry must find the alert there, not post another.
      const h = hotOnes[0]!;
      await db().outbox.update({ where: { idempotencyKey: `slack:${h.leadId}` }, data: { state: "sending", sendingSince: new Date(0), providerId: null } });
      await db().leadStep.delete({ where: { leadId_step: { leadId: h.leadId, step: "notify" } } });
      await db().lead.update({ where: { id: h.leadId }, data: { completedAt: null } });
      await db().inboundMessage.update({ where: { id: h.messageId }, data: { status: "queued" } });
      await runLead(h.messageId);
      const again = await db().outbox.findUniqueOrThrow({ where: { idempotencyKey: `slack:${h.leadId}` } });
      const step = await db().leadStep.findUnique({ where: { leadId_step: { leadId: h.leadId, step: "notify" } } });
      const outcome = (step?.detail as { result?: unknown } | null)?.result;
      const copies = await alertsFor(h.lid);
      check(outcome === "reconciled" && again.providerId === h.ts && copies === 1, `a retry after a crash found its alert in Slack and didn't post again (${String(outcome)}, ${copies} alert in the channel)`);
    } catch (e) {
      // The app reads the channel the same way before a retry, so this is a real setup problem, not just the check's.
      check(false, `read back from Slack failed: ${(e as Error).message}`);
    }
  }
  if (SHEET) {
    const sheet = getDeps().sheet;
    let rows = 0;
    for (const id of messageIds) { const m = await db().inboundMessage.findUniqueOrThrow({ where: { id } }); if (await sheet.has(leadIdOf(m.channel, m.externalId))) rows++; }
    check(stepOut.every((o) => o.sheet?.state === "done") && rows === 5, `read back from the Google Sheet: ${rows} of 5 messages have a row`);
  }
  check(callMs.length === 5, `HubSpot was called once per message (${callMs.length} syncs, 3 requests each)`);
} finally {
  // Local rows only (HubSpot keeps its records for you to look at).
  const leads = await db().lead.findMany({ where: { messageId: { in: messageIds } }, select: { id: true } });
  await db().outbox.deleteMany({ where: { OR: [{ idempotencyKey: { contains: run } }, ...leads.map((l) => ({ idempotencyKey: { contains: l.id } }))] } });
  await db().contact.deleteMany({ where: { tenantId: tenant.id, sandboxId: "", OR: [{ emailNorm: { in: [u1.email, u2.email] } }, { phoneE164: phone }] } });
  await db().inboundMessage.deleteMany({ where: { id: { in: messageIds } } });
  await closeDeps(); await closeQueue(); await closeDb();
}

if (callMs.length) {
  const t = JSON.parse(readFileSync(TIMINGS, "utf8"));
  const median = [...callMs].sort((a, b) => a - b)[Math.floor(callMs.length / 2)]!;
  t.hubspot = { calls: callMs.length, ms: callMs, medianMs: median, recordedAt: new Date().toISOString(), what: "the HubSpot step: contacts upsert, deals upsert and link (3 requests)", from: "a local machine, not the deployed server" };
  writeFileSync(TIMINGS, `${JSON.stringify(t, null, 2)}\n`);
  console.log(`\nHubSpot step times: ${callMs.join(", ")} ms (median ${median} ms), saved to live-timings.json`);
}
const failed = checks.filter(([ok]) => !ok).length;
console.log(failed ? `\n${failed} check(s) FAILED` : `\nAll ${checks.length} checks passed. Open HubSpot > Contacts and look for "Demo user 1" and "Demo user 2".`);
process.exit(failed ? 1 : 0);
