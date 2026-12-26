// The load test with nothing simulated behind it: generated leads through the real intake, queue and workers, read by
// Gemini on Google Cloud (billed), into the real HubSpot, Slack and a new Google Sheet, then read back from each one.
//
//   pnpm load:real --people 17 --cross 2 --resends 1 --workers 2 --yes-real     a 20-request trial (about $0.02)
//   pnpm load:real --yes-real                                                   1,000 requests (about $1)
//   pnpm load:real --target mock                                                rehearsal on the mock services
//   pnpm load:real --verify <run>                                             only read a finished run back again
//   pnpm load:real --cleanup <run> --yes-real                                   that run's HubSpot records to its bin
//
// What is still made up: the people and their messages; WhatsApp messages are signed and posted to our own intake, not
// sent through WhatsApp; follow-ups are written by the AI and held for approval, never sent.
// Every run has its own database and queue prefix, so the workers can't pick up anything else waiting on this machine.
// Needs: pnpm infra:up, a web build (pnpm --filter @lr/web build) and the worker image (pnpm load:image).
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { SHEET_COLUMNS } from "@lr/core";

const { values: a } = parseArgs({
  options: {
    people: { type: "string", default: "847" }, resends: { type: "string", default: "61" }, cross: { type: "string", default: "92" },
    rate: { type: "string", default: "100" }, workers: { type: "string", default: "4" }, concurrency: { type: "string", default: "25" },
    "kill-after": { type: "string" }, target: { type: "string", default: "real" }, "yes-real": { type: "boolean", default: false },
    model: { type: "string", default: "vertex:gemini-3.5-flash-lite" }, timeout: { type: "string", default: "1200" }, port: { type: "string", default: "3005" }, cleanup: { type: "string" }, verify: { type: "string" },
  },
});
const REAL = a.target !== "mock";
if (REAL && !a["yes-real"] && !a.verify) throw new Error("This writes to the real HubSpot, Slack and Google and costs money: add --yes-real (or --target mock to rehearse)");
const env = process.env;
const need = (k: string) => { const v = env[k]; if (!v) throw new Error(`${k} is empty in .env`); return v; };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sh = (cmd: string, args: string[], e: NodeJS.ProcessEnv = env) => execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], env: e }).trim();
const chunks = <T>(xs: T[], n = 100) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

// ---------- the services, read directly (not through the app) ----------
/** fetch for calls that are safe to repeat: a dropped connection mustn't lose a finished run's result. */
async function again(url: string, init: RequestInit): Promise<Response> {
  for (let i = 0; ; i++) {
    try { return await fetch(url, { ...init, signal: AbortSignal.timeout(20_000) }); }
    catch (e) { if (i >= 7) throw e; await sleep(2000 * (i + 1)); }
  }
}
async function hs<T>(method: string, path: string, body?: unknown): Promise<T> {
  for (let i = 0; ; i++) {
    const r = await again(`https://api.hubapi.com${path}`, { method, headers: { authorization: `Bearer ${need("HUBSPOT_TOKEN")}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    if (r.status === 429 && i < 5) { await sleep(3000); continue; }
    if (r.status === 204) return undefined as T;
    const j = (await r.json().catch(() => null)) as T & { message?: string };
    if (!r.ok) throw new Error(`HubSpot ${method} ${path}: ${r.status} ${j?.message ?? ""}`);
    return j;
  }
}
const hsContacts = async () => (await hs<{ total: number }>("POST", "/crm/v3/objects/contacts/search", { limit: 1 })).total;
type Hist = { ok: boolean; error?: string; messages?: { ts: string; metadata?: { event_payload?: { leadId?: string } } }[]; response_metadata?: { next_cursor?: string } };
async function slackAlerts(channel: string, sinceS: number): Promise<{ ts: string; leadId: string }[]> {
  const out: { ts: string; leadId: string }[] = [];
  for (let cursor = ""; ;) {
    const r = await again(`https://slack.com/api/conversations.history?channel=${channel}&include_all_metadata=true&limit=200&oldest=${sinceS}${cursor && `&cursor=${encodeURIComponent(cursor)}`}`, { headers: { authorization: `Bearer ${need("SLACK_BOT_TOKEN")}` } });
    if (r.status === 429) { await sleep(Number(r.headers.get("retry-after") ?? 5) * 1000); continue; }
    const j = (await r.json()) as Hist;
    if (!j.ok) throw new Error(`Slack history: ${j.error} (is the bot invited to the load channel?)`);
    for (const m of j.messages ?? []) { const leadId = m.metadata?.event_payload?.leadId; if (leadId) out.push({ ts: m.ts, leadId }); }
    cursor = j.response_metadata?.next_cursor ?? "";
    if (!cursor) return out;
  }
}
async function google<T>(method: string, path: string, body?: unknown): Promise<T> {
  const { googleAccessToken } = await import("@lr/service");
  const r = await (method === "GET" ? again : fetch)(`https://sheets.googleapis.com/v4/spreadsheets${path}`, { method, headers: { authorization: `Bearer ${await googleAccessToken()}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const j = (await r.json()) as T & { error?: { message: string } };
  if (!r.ok) throw new Error(`Google Sheets: ${r.status} ${j.error?.message ?? ""}`);
  return j;
}

// ---------- --cleanup ----------
if (a.cleanup) {
  const f = JSON.parse(readFileSync(`load/out/${a.cleanup}/hubspot-ids.json`, "utf8")) as { contacts: string[]; deals: string[] };
  for (const [type, ids] of Object.entries(f)) for (const c of chunks(ids)) await hs("POST", `/crm/v3/objects/${type}/batch/archive`, { inputs: c.map((id) => ({ id })) });
  console.log(`moved ${f.contacts.length} contacts and ${f.deals.length} deals to HubSpot's recycle bin (restorable for 90 days)`);
  process.exit(0);
}

// ---------- before anything is written ----------
const run = a.verify ?? `r${Date.now().toString(36)}`;
const dir = `load/out/${run}`;
/** What reading the run back needs, saved while it runs. */
type Start = { startedAt: string; startS: number; contactsBefore: number; sheetId: string; workers: number; concurrency: number; killedAfterS: number | null; k6Code: number };
const saved = a.verify ? (JSON.parse(readFileSync(`${dir}/start.json`, "utf8")) as Start) : null;
const people = Number(a.people), workers = saved?.workers ?? Number(a.workers), concurrency = saved?.concurrency ?? Number(a.concurrency);
const MOCKS = env.MOCK_BASE_URL ?? "http://localhost:4010";
const channel = REAL ? need("LOAD_SLACK_CHANNEL_ID") : "C0MOCKDEMO";
let contactsBefore = saved?.contactsBefore ?? 0;
if (saved) console.log(`== ${run}: reading it back, sending nothing`);
else if (REAL) {
  if (channel === env.SLACK_CHANNEL_ID) throw new Error("LOAD_SLACK_CHANNEL_ID is the demo's channel; use one of its own");
  contactsBefore = await hsContacts();
  if (contactsBefore + people > 1000) throw new Error(`HubSpot has ${contactsBefore} contacts; ${people} more would pass the free account's 1,000. Clean up an earlier run first (--cleanup <run>)`);
  await slackAlerts(channel, Math.floor(Date.now() / 1000));
  if (24 * 3600 - ((Date.now() / 1000) % (24 * 3600)) < 1800) throw new Error("less than 30 minutes to midnight UTC, when the AI call limit starts over: run it after");
} else {
  await fetch(`${MOCKS}/_reset`, { method: "POST" });
  await fetch(`${MOCKS}/_faults`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ llmLatencyMs: [300, 800] }) });
}

const dbName = `leadrouter_${run}`;
const compose = ["compose", "-f", "infra/docker-compose.yml", "-f", "infra/docker-compose.real.yml", "--env-file", ".env", "--profile", "load"];
const hostDb = `postgresql://postgres:postgres@localhost:5462/${dbName}?schema=lead_router`;
const pg = sh("docker", ["compose", "-f", "infra/docker-compose.yml", "--env-file", ".env", "ps", "-q", "postgres"]);
if (!saved) {
sh("docker", ["exec", pg, "psql", "-U", "postgres", "-qc", `CREATE DATABASE ${dbName}`]);
sh("docker", ["exec", pg, "psql", "-U", "postgres", "-d", dbName, "-qc", "CREATE EXTENSION IF NOT EXISTS pg_trgm; CREATE SCHEMA IF NOT EXISTS lead_router;"]);
sh("pnpm", ["-s", "--filter", "@lr/db", "exec", "prisma", "migrate", "deploy"], { ...env, DATABASE_URL: hostDb, DATABASE_URL_DIRECT: "" });
}

// This process, the web app and the workers all use the run's own database and prefix.
const own = { DATABASE_URL: hostDb, REDIS_PREFIX: `lrload:${run}`, JOB_ATTEMPTS: "8", QUEUE_BACKEND: "bullmq", OUTBOUND: "services", ALLOW_SANDBOX_HEADER: "1", FOLLOWUP_SEND_MODE: "approval" };
Object.assign(env, own);
const { closeDb, db } = await import("@lr/db");
const { closeDeps, getDeps } = await import("@lr/service");

let sheetId = saved?.sheetId ?? "lead-router-mock";
if (REAL && !saved) {
  const s = await google<{ spreadsheetId: string; spreadsheetUrl: string }>("POST", "", { properties: { title: `Lead Router – load test ${run} (generated data)` }, sheets: [{ properties: { title: "Leads", gridProperties: { frozenRowCount: 1 } } }] });
  sheetId = s.spreadsheetId;
  await google("POST", `/${sheetId}/values/Leads!A1:append?valueInputOption=RAW`, { values: [[...SHEET_COLUMNS]] });
  console.log(`sheet: ${s.spreadsheetUrl}`);
}
if (!saved) sh("npx", ["tsx", "--env-file=.env", "load/gen.ts", "--run", run, "--people", a.people!, "--resends", a.resends!, "--cross", a.cross!, "--real"]);
const expected = JSON.parse(readFileSync(`${dir}/expected.json`, "utf8")) as { requests: number; uniqueMessages: number; contacts: number };
const llmCalls = Math.ceil(expected.uniqueMessages * 1.5) + 5; // a hard stop on spending: every try counts
if (!saved) console.log(`== ${run} (${REAL ? "REAL services" : "rehearsal on the mocks"}): ${expected.requests} requests, ${expected.uniqueMessages} unique messages from ${expected.contacts} people; at most ${llmCalls} AI calls`);

const workerEnv: NodeJS.ProcessEnv = {
  ...env, LOAD_UID: `${process.getuid!()}:${process.getgid!()}`, LOAD_WORKER_DATABASE_URL: `postgresql://postgres:postgres@postgres:5432/${dbName}?schema=lead_router`,
  LOAD_REDIS_PREFIX: own.REDIS_PREFIX, LOAD_AI_MODE: REAL ? "live" : "mock", LOAD_LLM_CHAIN: a.model, LOAD_LLM_CALLS: String(llmCalls),
  LOAD_CRM_MODE: REAL ? "hubspot" : "mock", LOAD_SLACK_MODE: REAL ? "real" : "mock", LOAD_SLACK_CHANNEL_ID: channel, LOAD_SHEETS_MODE: REAL ? "real" : "mock", LOAD_SHEET_ID: sheetId,
  LOAD_SLACK_MS: REAL ? "1100" : "250", // a rehearsal needn't wait at Slack's pace
  LOAD_JOB_ATTEMPTS: own.JOB_ATTEMPTS, LOAD_CONCURRENCY: a.concurrency,
};
const dc = (...args: string[]) => sh("docker", [...compose, ...args], workerEnv);
let web: ChildProcess | undefined;
let code = 1;
let startS = saved?.startS ?? 0, k6Code = saved?.k6Code ?? 1;
let startedAt = saved?.startedAt ?? "";
try {
  if (!saved) {
  web = spawn("node_modules/.bin/next", ["start", "-p", a.port!], { cwd: "apps/web", env: { ...env, NODE_ENV: "production" }, stdio: ["ignore", "ignore", "inherit"] });
  const BASE = `http://localhost:${a.port}`;
  for (let i = 0; !(await fetch(`${BASE}/api/health`).then((r) => r.ok).catch(() => false)); i++) { if (i > 60 || web.exitCode !== null) throw new Error("the web app did not start"); await sleep(500); }
  for (let i = 0; i < 10; i++) for (const c of ["form", "email", "whatsapp"]) await fetch(`${BASE}/api/intake/${c}`); // load the routes: a fresh server's first answers are slow

  dc("up", "-d", "--no-build", "--force-recreate", "--scale", `worker=${workers}`, "worker");
  const ids = () => dc("ps", "-q", "worker").split("\n").filter(Boolean);
  for (let i = 0; ids().filter((id) => sh("docker", ["logs", id]).includes(" up: ")).length < workers; i++) { if (i > 60) throw new Error("the workers did not start"); await sleep(500); }
  console.log(`${workers} worker(s) up, ${a.concurrency} leads at a time each`);

  startS = Math.floor(Date.now() / 1000) - 5;
  startedAt = new Date().toISOString();
  const k6 = spawn("docker", ["run", "--rm", "--network", "host", "--user", `${process.getuid!()}`, "-v", `${process.cwd()}/load:/load`, "grafana/k6:1.5.0", "run", "--quiet", "-e", `FILE=/load/out/${run}/requests.json`, "-e", `RATE=${a.rate}`, "-e", `BASE=${BASE}`, "/load/k6/replay.js"], { stdio: ["ignore", "inherit", "inherit"] });
  const k6Done = new Promise<number>((r) => k6.on("exit", (c) => r(c ?? 1)));
  if (a["kill-after"]) { await sleep(Number(a["kill-after"]) * 1000); const id = ids()[0]!; sh("docker", ["kill", id]); console.log(`killed worker ${id.slice(0, 12)}`); }
  k6Code = await k6Done;
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${dir}/start.json`, JSON.stringify({ startedAt, startS, contactsBefore, sheetId, workers, concurrency, killedAfterS: a["kill-after"] ? Number(a["kill-after"]) : null, k6Code } satisfies Start, null, 2));

  // ---------- wait until everything is delivered ----------
  const t0 = Date.now();
  for (let last = ""; ; await sleep(1000)) {
    const [inFlight, unsent] = await Promise.all([
      db().inboundMessage.count({ where: { status: { in: ["queued", "processing"] } } }),
      db().outbox.groupBy({ by: ["kind"], where: { kind: { in: ["crm", "slack", "sheet"] }, state: { in: ["queued", "sending"] } }, _count: true }),
    ]);
    const now = `${inFlight} in flight; unsent: ${unsent.map((u) => `${u.kind} ${u._count}`).join(", ") || "none"}`;
    if (now !== last && (Date.now() - t0) % 10_000 < 1100) console.log(now);
    last = now;
    if (!inFlight && !unsent.length) break;
    if (Date.now() - t0 > Number(a.timeout) * 1000) { console.log(`timed out: ${now}`); break; }
  }

  }

  // ---------- what the run did, from our database ----------
  const [messages, failed, leads, finished, contactRows, dead, tiers, failedSends, followupsSent] = await Promise.all([
    db().inboundMessage.count(), db().inboundMessage.count({ where: { status: "failed" } }), db().lead.count(), db().lead.count({ where: { completedAt: { not: null } } }),
    db().contact.findMany({ select: { key: true, crmId: true, crmDealId: true } }), db().deadLetter.count(), db().lead.groupBy({ by: ["tier"], _count: true }),
    db().outbox.count({ where: { state: "failed" } }), db().outbox.count({ where: { kind: "followup" } }),
  ]);
  const tier = Object.fromEntries(tiers.map((t) => [t.tier ?? "none", t._count])) as Record<string, number>;
  // Alerts go out for hot leads, and for leads a person should check (the AI's answer failed its check: core/safety.ts).
  const [{ n: hot }] = await db().$queryRaw<[{ n: number }]>`SELECT count(*)::int AS n FROM "Lead" WHERE tier = 'hot' OR jsonb_array_length(coalesce(extracted->'review', '[]'::jsonb)) > 0`;
  const [t] = await db().$queryRaw<Record<string, number>[]>`
    WITH m AS (SELECT min("createdAt") AS t0 FROM "InboundMessage"), e AS (SELECT * FROM "LeadStep" WHERE step = 'extract')
    SELECT (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM "doneAt" - "startedAt")) FROM e)::float AS "aiP50s",
           (SELECT percentile_cont(0.95) WITHIN GROUP (ORDER BY extract(epoch FROM "doneAt" - "startedAt")) FROM e)::float AS "aiP95s",
           (SELECT sum(attempts) - count(*) FROM e)::int AS "aiRetries",
           (SELECT sum((detail->'usage'->>'inputTokens')::int) FROM e)::int AS "tokensIn", (SELECT sum((detail->'usage'->>'outputTokens')::int) FROM e)::int AS "tokensOut",
           (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM l."completedAt" - i."createdAt")) FROM "Lead" l JOIN "InboundMessage" i ON i.id = l."messageId")::float AS "leadP50s",
           (SELECT percentile_cont(0.95) WITHIN GROUP (ORDER BY extract(epoch FROM l."completedAt" - i."createdAt")) FROM "Lead" l JOIN "InboundMessage" i ON i.id = l."messageId")::float AS "leadP95s",
           (SELECT extract(epoch FROM max("doneAt") - m.t0) FROM e, m GROUP BY m.t0)::float AS "lastAiReadS",
           (SELECT extract(epoch FROM max(o."updatedAt") - m.t0) FROM "Outbox" o, m WHERE o.kind = 'crm' AND o.state = 'sent' GROUP BY m.t0)::float AS "lastHubspotS",
           (SELECT extract(epoch FROM max(o."updatedAt") - m.t0) FROM "Outbox" o, m WHERE o.kind = 'slack' AND o.state = 'sent' GROUP BY m.t0)::float AS "lastSlackS",
           (SELECT extract(epoch FROM max(o."updatedAt") - m.t0) FROM "Outbox" o, m WHERE o.kind = 'sheet' AND o.state = 'sent' GROUP BY m.t0)::float AS "lastSheetS"`;
  const { redis } = getDeps();
  const log = ((await redis.eval("return redis.call('LRANGE', KEYS[1], 0, -1)", [`${own.REDIS_PREFIX}:hubspot:log`], [])) as string[]).map((l) => l.split(":").map(Number) as [number, number]).sort((x, y) => x[0] - y[0]);
  let peak = 0;
  for (let i = 0, j = 0; i < log.length; i++) { while (log[i]![0] - log[j]![0] >= 10_000) j++; peak = Math.max(peak, i - j + 1); }
  const rejected = log.filter(([, s]) => s === 429).length;
  const aiCalls = Number((await redis.get(`${own.REDIS_PREFIX}:llm:${startedAt.slice(0, 10)}`)) ?? 0);

  // ---------- and what the services say ----------
  let inHubspot = 0, dealsIn = 0, linked = 0, alerts: string[] = [], rows: string[] = [], added: number | null = null;
  if (REAL) {
    const read = async (type: string, idProperty: string, ids: string[]) => (await Promise.all(chunks(ids).map((c) => hs<{ results: { id: string; properties: Record<string, string> }[] }>("POST", `/crm/v3/objects/${type}/batch/read`, { idProperty, properties: [idProperty], inputs: c.map((id) => ({ id })) })))).flatMap((r) => r.results);
    const keys = contactRows.map((c) => c.key);
    const [cs, ds] = [await read("contacts", "lr_key", keys), await read("deals", "lr_deal_key", keys)];
    writeFileSync(`${dir}/hubspot-ids.json`, JSON.stringify({ contacts: cs.map((c) => c.id), deals: ds.map((d) => d.id) }));
    inHubspot = new Set(cs.map((c) => c.properties.lr_key)).size; dealsIn = new Set(ds.map((d) => d.properties.lr_deal_key)).size;
    const contactOf = new Map(cs.map((c) => [c.properties.lr_key, c.id])), dealKey = new Map(ds.map((d) => [d.id, d.properties.lr_deal_key]));
    for (const c of chunks(ds.map((d) => d.id))) {
      const r = await hs<{ results: { from: { id: string }; to: { toObjectId: string | number }[] }[] }>("POST", "/crm/v4/associations/deals/contacts/batch/read", { inputs: c.map((id) => ({ id })) });
      linked += r.results.filter((x) => x.to.length === 1 && String(x.to[0]!.toObjectId) === contactOf.get(dealKey.get(x.from.id))).length;
    }
    for (let i = 0; i < 12; i++) { added = (await hsContacts()) - contactsBefore; if (added === contactRows.length) break; await sleep(5000); } // HubSpot's search lags its writes
    alerts = (await slackAlerts(channel, startS)).map((m) => m.leadId);
    rows = ((await google<{ values?: string[][] }>("GET", `/${sheetId}/values/Leads!A2:A`)).values ?? []).map((r) => r[0]!);
  } else {
    const st = (await (await fetch(`${MOCKS}/_stats`)).json()) as { hubspot: { contacts: unknown[]; deals: unknown[]; links: unknown[] }; slack: { messages: Hist["messages"] }; sheets: Record<string, string[][]> };
    inHubspot = added = st.hubspot.contacts.length; dealsIn = st.hubspot.deals.length; linked = st.hubspot.links.length;
    alerts = (st.slack.messages ?? []).flatMap((m) => m.metadata?.event_payload?.leadId ?? []); rows = (st.sheets[`${sheetId}!Leads`] ?? []).map((r) => r[0]!);
  }
  const mine = (id: string) => id.split(":")[1]?.startsWith(`${run}-`);
  alerts = alerts.filter(mine);
  const uniq = (xs: string[]) => new Set(xs).size;
  const n = contactRows.length;
  // No contact is made for spam. Every generated lead is a real request, so each person here is a mistake by the AI.
  const [{ people: calledSpam }] = await db().$queryRaw<[{ people: number }]>`SELECT count(DISTINCT coalesce(i."fromPhone", i."fromEmail"))::int AS people FROM "Lead" l JOIN "InboundMessage" i ON i.id = l."messageId" WHERE l."contactId" IS NULL AND l.tier = 'spam'`;
  const [{ n: kept }] = await db().$queryRaw<[{ n: number }]>`SELECT count(*)::int AS n FROM "Lead" WHERE extracted->'review' @> '[{"kind":"not-spam"}]'::jsonb`;
  const checks: [string, boolean, string][] = [
    ["every request answered 200", k6Code === 0, `k6 exit ${k6Code}`],
    ["messages stored = unique messages sent", messages === expected.uniqueMessages, `${messages} / ${expected.uniqueMessages}`],
    ["one finished lead per message, none failed", finished === messages && leads === messages && failed === 0, `${finished} finished, ${failed} failed`],
    ["every person is a contact, or was filtered as spam", n + calledSpam === expected.contacts, `${n} + ${calledSpam} / ${expected.contacts}`],
    ["the AI called no real request spam", calledSpam + kept === 0, `${calledSpam} people filtered, ${kept} messages kept by the safety net`],
    ["HubSpot has every contact", inHubspot === n, `${inHubspot} / ${n}`],
    ["HubSpot gained exactly that many contacts", added === n, `${added} / ${n}`],
    ["HubSpot has one deal per contact, linked to it", dealsIn === n && linked === n, `${dealsIn} deals, ${linked} linked / ${n}`],
    ["HubSpot: never more than 100 answers in 10 s", peak <= 100, `peak ${peak}, ${rejected} refused with 429`],
    ["Slack: one alert per hot lead or lead to check, none twice", alerts.length === hot && uniq(alerts) === hot, `${alerts.length} alerts, ${uniq(alerts)} leads / ${hot} hot`],
    ["Sheet: one row per lead, none twice", rows.length === leads && uniq(rows) === leads, `${rows.length} rows, ${uniq(rows)} leads / ${leads}`],
    ["no dead letters or failed sends", dead === 0 && failedSends === 0, `${dead}, ${failedSends}`],
    ["no follow-up was sent", followupsSent === 0, `${followupsSent}`],
  ];
  for (const [name, ok, detail] of checks) console.log(`${ok ? "ok  " : "FAIL"}  ${name}  (${detail})`);
  const cost = ((t?.tokensIn ?? 0) * 0.3 + (t?.tokensOut ?? 0) * 2.5) / 1e6;
  const result = {
    run, startedAt, at: new Date().toISOString(), target: a.target, pass: checks.every(([, ok]) => ok), checks: checks.map(([name, ok, detail]) => ({ name, ok, detail })),
    workers, concurrency, killedAfterS: saved ? saved.killedAfterS : a["kill-after"] ? Number(a["kill-after"]) : null, requests: expected.requests, messages, contacts: n, calledSpam, tier, timings: t, aiCalls,
    aiCostUsd: Number(cost.toFixed(4)), hubspot: { requests: log.length, peakPer10s: peak, rejected429: rejected }, slackAlerts: alerts.length, sheetRows: rows.length, sheetId,
    intake: JSON.parse(readFileSync(`${dir}/k6-summary.json`, "utf8")),
  };
  writeFileSync(`${dir}/result.json`, JSON.stringify(result, null, 2));
  console.log(JSON.stringify({ tier, ...t, aiCalls, aiCostUsd: result.aiCostUsd, hubspot: result.hubspot, intake: result.intake }, null, 1));
  console.log(`${result.pass ? "PASS" : "FAIL"} (${dir}/result.json)`);
  code = result.pass ? 0 : 1;
} finally {
  if (!saved) writeFileSync(`${dir}/workers.log`, (() => { try { return dc("logs", "--no-color", "worker"); } catch { return ""; } })());
  if (!saved) try { dc("rm", "-sf", "worker"); } catch (e) { console.error(`workers may still be running: ${(e as Error).message}`); } // never leave workers holding real settings
  web?.kill("SIGTERM");
  await closeDeps(); await closeDb();
}
process.exit(code);
