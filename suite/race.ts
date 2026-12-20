// The race: one new person writes on two channels at the same moment (WhatsApp, and the web form with the same
// phone plus an email). Done right, that is one contact. Each trial uses a new person, posts both messages at once,
// waits for both sheet rows, then counts the HubSpot contacts (in the mock) that carry that phone number.
//
//   pnpm race --target n8n|prod [--trials 10]
//
// Needs the mocks and the target running, as for the suite. Writes suite/out/race-<target>.json.
import { mkdirSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { signWhatsapp, toWire, type Channel } from "@lr/core";

const { values: args } = parseArgs({
  options: {
    target: { type: "string", default: "prod" },
    trials: { type: "string", default: "10" },
    mocks: { type: "string", default: process.env.MOCK_BASE_URL ?? "http://localhost:4010" },
    url: { type: "string" },
    out: { type: "string", default: "suite/out" },
  },
});
const target = args.target as "n8n" | "prod";
const MOCKS = args.mocks!;
const BASE = args.url ?? (target === "n8n" ? "http://localhost:5678/webhook/lr" : "http://localhost:3000/api/intake");
const SECRET = process.env.WHATSAPP_APP_SECRET ?? "local-only-whatsapp-secret-change-me";
// The sheet the target writes to: the local n8n has its own setting (LR_N8N_SHEET_ID in compose), so a real SHEET_ID
// in .env must not send the n8n run to watch a sheet n8n never writes.
const SHEET = `${(target === "n8n" ? process.env.LR_N8N_SHEET_ID : process.env.SHEET_ID) || "lead-router-mock"}!Leads`;
const runId = `r${Date.now().toString(36)}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Stats = { hubspot: { contacts: Record<string, string>[] }; sheets: Record<string, unknown[][]> };
const stats = async () => (await (await fetch(`${MOCKS}/_stats`)).json()) as Stats;

async function post(channel: Channel, externalId: string, from: { name: string; phone: string; email?: string }, body: string) {
  const wire = JSON.stringify(toWire({ channel, externalId, from, body, receivedAt: new Date().toISOString() }));
  const headers: Record<string, string> = { "content-type": "application/json", "x-lr-sandbox": runId };
  if (channel === "whatsapp") headers["x-hub-signature-256"] = signWhatsapp(wire, SECRET);
  const r = await fetch(`${BASE}/${channel}`, { method: "POST", headers, body: wire });
  if (!r.ok) throw new Error(`${channel} intake answered ${r.status} ${await r.text()}`);
}

const digits = (s: string | undefined) => (s ?? "").replace(/\D/g, "");

console.log(`race: target=${target} url=${BASE} trials=${args.trials} run=${runId}`);
await fetch(`${MOCKS}/_reset`, { method: "POST" });
const results: { trial: number; phone: string; contacts: number }[] = [];

for (let i = 1; i <= Number(args.trials); i++) {
  const n = String(Date.now() % 10000).padStart(4, "0");
  const phone = `+1555019${n}`;
  const who = { name: `Nadia Rahimi ${i}`, phone };
  const text = `Hi, this is Nadia from Cedar Physio. We need an online booking site with reminders, budget about $3,000, next month.`;
  const rowsBefore = (await stats()).sheets[SHEET]?.length ?? 0;
  await Promise.all([
    post("whatsapp", `wamid.${runId}-${i}`, who, text),
    post("form", `form-${runId}-${i}`, { ...who, email: `nadia${i}.${runId}@cedar-physio.example` }, text),
  ]);
  const until = Date.now() + 60_000;
  while (((await stats()).sheets[SHEET]?.length ?? 0) < rowsBefore + 2) {
    if (Date.now() > until) throw new Error(`trial ${i}: timed out waiting for both sheet rows`);
    await sleep(250);
  }
  await sleep(target === "prod" ? 2500 : 500); // prod syncs HubSpot in a batch every second or so
  const contacts = (await stats()).hubspot.contacts.filter((c) => digits(c.phone ?? c.lr_phone_e164).endsWith(digits(phone))).length;
  results.push({ trial: i, phone, contacts });
  console.log(`  trial ${i}: ${contacts} contact${contacts === 1 ? "" : "s"}`);
  await sleep(200);
}

const doubled = results.filter((r) => r.contacts > 1).length;
const missing = results.filter((r) => r.contacts === 0).length;
const summary = { target, trials: results.length, oneContact: results.length - doubled - missing, doubled, missing, at: new Date().toISOString(), results };
mkdirSync(args.out!, { recursive: true });
writeFileSync(`${args.out}/race-${target}.json`, JSON.stringify(summary, null, 2));
console.log(`\n${target}: ${summary.oneContact} of ${summary.trials} trials made one contact, ${doubled} made two or more, ${missing} made none.`);
// The production edition must make exactly one contact every time; the n8n result is recorded, not enforced.
if (target === "prod" && summary.oneContact !== summary.trials) process.exit(1);
