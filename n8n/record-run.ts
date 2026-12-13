// Records one real run of the n8n edition for the /n8n page: resets the mocks, sends fixture F01 (a hot WhatsApp lead) to the local
// n8n with a fresh message id, waits until the execution has finished (follow-ups included, so run n8n with a short
// LR_FOLLOWUP_UNIT_SECONDS), and writes what each node did to n8n/run-recording.json.
//
//   pnpm n8n:record        (needs the mocks and n8n; login from N8N_OWNER_EMAIL / N8N_OWNER_PASSWORD in .env)
//
// Kept per node: when it started, how long it took, how many items it passed on, and a short preview of the first
// item. No credentials are part of execution data; the preview is cut to a few fields anyway.
import { writeFileSync } from "node:fs";
import { signWhatsapp, toWire } from "@lr/core";
import fixtures from "../fixtures/leads.json" with { type: "json" };

const N8N = process.env.N8N_URL ?? "http://localhost:5678";
const SECRET = process.env.WHATSAPP_APP_SECRET ?? "local-only-whatsapp-secret-change-me";
const OUT = new URL("./run-recording.json", import.meta.url);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function login(): Promise<string> {
  const r = await fetch(`${N8N}/rest/login`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ emailOrLdapLoginId: process.env.N8N_OWNER_EMAIL, password: process.env.N8N_OWNER_PASSWORD }),
  });
  if (!r.ok) throw new Error(`n8n login failed: ${r.status}`);
  return (r.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).join("; ");
}

/** n8n stores run data in the "flatted" format: one array, where every string in an object is an index into it. */
function unflatten(text: string): unknown {
  const arr = JSON.parse(text) as unknown[];
  const done = new Map<number, unknown>();
  const get = (i: number): unknown => {
    if (done.has(i)) return done.get(i);
    const v = arr[i];
    if (typeof v !== "object" || v === null) { done.set(i, v); return v; }
    const out: Record<string, unknown> | unknown[] = Array.isArray(v) ? [] : {};
    done.set(i, out);
    for (const [k, x] of Object.entries(v)) (out as Record<string, unknown>)[k] = typeof x === "string" ? get(Number(x)) : x;
    return out;
  };
  return get(0);
}

type Exec = { id: string; workflowId: string; mode: string; status: string; startedAt: string; stoppedAt: string | null };
type NodeRun = { startTime: number; executionTime: number; executionStatus?: string; data?: { main?: ({ json: Record<string, unknown> }[] | null)[] } };

const DROP = new Set(["headers", "params", "query", "webhookUrl", "userPrompt", "executionMode", "url"]);
/** A short look at an item: strings cut to 140 characters, objects one level deep, request plumbing left out. */
function preview(v: unknown, depth = 0): unknown {
  if (typeof v === "string") return v.length > 140 ? `${v.slice(0, 140)}…` : v;
  if (typeof v !== "object" || v === null) return v;
  if (depth >= 2) return Array.isArray(v) ? `[${v.length} items]` : "{…}";
  if (Array.isArray(v)) return v.slice(0, 3).map((x) => preview(x, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v).filter(([k]) => !DROP.has(k)).slice(0, 10)) out[k] = preview(x, depth + 1);
  return out;
}

const cookie = await login();
// A clean mock HubSpot, so F01 is a new contact and the run goes through the follow-ups.
await fetch(`${process.env.MOCK_BASE_URL ?? "http://localhost:4010"}/_reset`, { method: "POST" });
const f = fixtures.leads.find((l) => l.id === "F01")!;
const externalId = `wamid.record-${Date.now().toString(36)}`;
const body = JSON.stringify(toWire({ ...f.message, channel: "whatsapp", externalId, receivedAt: new Date().toISOString() }));
const sentAt = new Date();
const r = await fetch(`${N8N}/webhook/lr/whatsapp`, {
  method: "POST", body, headers: { "content-type": "application/json", "x-hub-signature-256": signWhatsapp(body, SECRET) },
});
if (!r.ok) throw new Error(`webhook answered ${r.status}`);
console.log(`sent F01 as ${externalId}; waiting for the execution to finish (follow-ups included)…`);

let exec: Exec | undefined;
for (const until = Date.now() + 10 * 60_000; Date.now() < until; await sleep(3000)) {
  const list = (await (await fetch(`${N8N}/rest/executions?limit=10`, { headers: { cookie } })).json()) as { data: { results: Exec[] } };
  exec = list.data.results.find((e) => e.mode !== "error" && new Date(e.startedAt) >= new Date(sentAt.getTime() - 2000));
  if (exec && exec.status !== "running" && exec.status !== "waiting" && exec.status !== "new") break;
}
if (!exec || exec.status !== "success") throw new Error(`execution did not finish successfully: ${exec?.status ?? "not found"}`);

const full = (await (await fetch(`${N8N}/rest/executions/${exec.id}`, { headers: { cookie } })).json()) as { data: { data: string } };
const data = unflatten(full.data.data) as { resultData: { runData: Record<string, NodeRun[]> } };
const t0 = new Date(exec.startedAt).getTime();
const nodes = Object.entries(data.resultData.runData)
  .flatMap(([name, runs]) => runs.map((run) => {
    const items = (run.data?.main ?? []).flatMap((o) => o ?? []);
    return { node: name, startMs: run.startTime - t0, tookMs: run.executionTime, items: items.length, output: items[0] ? preview(items[0].json) : null };
  }))
  .sort((a, b) => a.startMs - b.startMs);

const recording = {
  about: "One real execution of the n8n edition, recorded by n8n/record-run.ts against the mock services. Fixture F01 (a hot WhatsApp lead). A 'day' was " +
    `${process.env.LR_FOLLOWUP_UNIT_SECONDS ?? "30"} s, so the day-2 and day-5 waits are short.`,
  n8nVersion: (await (await fetch(`${N8N}/rest/settings`, { headers: { cookie } })).json() as { data?: { versionCli?: string } }).data?.versionCli ?? null,
  fixture: "F01",
  message: f.message.body,
  startedAt: exec.startedAt,
  finishedAt: exec.stoppedAt,
  nodes,
};
writeFileSync(OUT, `${JSON.stringify(recording, null, 2)}\n`);
console.log(`execution ${exec.id}: ${nodes.length} node runs over ${((new Date(exec.stoppedAt!).getTime() - t0) / 1000).toFixed(1)} s, written to n8n/run-recording.json`);
