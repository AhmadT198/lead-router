// Sets up the local n8n edition end to end: credentials, build, import, publish, restart.
//   pnpm n8n:setup            (mocks: dummy tokens, nothing real is called)
//   pnpm n8n:setup --real     (uses the keys in .env for the LLM and Slack; HubSpot stays mock until HUBSPOT_TOKEN is set)
//   pnpm n8n:setup --create-owner   (a fresh n8n, e.g. CI: creates the owner account first)
// Login: N8N_OWNER_EMAIL / N8N_OWNER_PASSWORD from .env. Never prints a secret.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const N8N = process.env.N8N_URL ?? "http://localhost:5678";
const CONTAINER = process.env.N8N_CONTAINER ?? "leadrouter-n8n-1";
const real = process.argv.includes("--real");
const root = fileURLToPath(new URL("..", import.meta.url));

async function login(): Promise<string> {
  const r = await fetch(`${N8N}/rest/login`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ emailOrLdapLoginId: process.env.N8N_OWNER_EMAIL, password: process.env.N8N_OWNER_PASSWORD }),
  });
  if (!r.ok) throw new Error(`n8n login failed: ${r.status}`);
  return (r.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).join("; ");
}

type Cred = { id: string; name: string; type: string };
async function upsertCredential(cookie: string, name: string, type: string, data: Record<string, unknown>): Promise<Cred> {
  const h = { cookie, "content-type": "application/json" };
  const list = (await (await fetch(`${N8N}/rest/credentials`, { headers: h })).json()) as { data: Cred[] };
  const existing = list.data.find((c) => c.name === name && c.type === type);
  const r = existing
    ? await fetch(`${N8N}/rest/credentials/${existing.id}`, { method: "PATCH", headers: h, body: JSON.stringify({ name, type, data }) })
    : await fetch(`${N8N}/rest/credentials`, { method: "POST", headers: h, body: JSON.stringify({ name, type, data }) });
  if (!r.ok) throw new Error(`credential ${name}: ${r.status} ${(await r.text()).slice(0, 200)}`);
  const c = ((await r.json()) as { data: Cred }).data;
  console.log(`credential ok: ${name} (${existing ? "updated" : "created"})`);
  return c;
}

const sh = (cmd: string, args: string[]) => execFileSync(cmd, args, { cwd: root, stdio: ["ignore", "pipe", "pipe"] }).toString();

// A fresh n8n (CI) has no owner yet: --create-owner sets one up from N8N_OWNER_EMAIL / N8N_OWNER_PASSWORD.
if (process.argv.includes("--create-owner")) {
  const r = await fetch(`${N8N}/rest/owner/setup`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: process.env.N8N_OWNER_EMAIL, firstName: "Demo", lastName: "Owner", password: process.env.N8N_OWNER_PASSWORD }),
  });
  console.log(r.ok ? "owner created" : `owner not created (${r.status}; already set up?)`);
}
const cookie = await login();
const bearer = (token: string | undefined) => ({ name: "Authorization", value: `Bearer ${token || "mock-token"}` });
// n8n's OpenAI model node calls the credential's URL (its own baseURL option is not used), so the endpoint lives here:
// the mock LLM, or Gemini's OpenAI-compatible endpoint with --real. A dummy key never leaves this machine.
const llmReal = real && !!process.env.GOOGLE_API_KEY;
const llm = await upsertCredential(cookie, "LLM (OpenAI-compatible)", "openAiApi", {
  apiKey: llmReal ? process.env.GOOGLE_API_KEY : "mock-key",
  url: llmReal ? "https://generativelanguage.googleapis.com/v1beta/openai" : (process.env.LR_N8N_LLM_BASE_URL ?? "http://host.docker.internal:4010/llm/v1"),
});
const hubspot = await upsertCredential(cookie, "HubSpot private app token", "httpHeaderAuth", bearer(process.env.HUBSPOT_TOKEN));
const slack = await upsertCredential(cookie, "Slack bot token", "httpHeaderAuth", bearer(real ? process.env.SLACK_BOT_TOKEN : undefined));

mkdirSync(`${root}/.tmp`, { recursive: true });
const credsFile = `${root}/.tmp/n8n-creds.json`;
writeFileSync(credsFile, JSON.stringify({ llm: { id: llm.id, name: llm.name }, hubspot: { id: hubspot.id, name: hubspot.name }, slack: { id: slack.id, name: slack.name } }, null, 2));

console.log(sh("pnpm", ["exec", "tsx", "n8n/build.ts", "--creds", credsFile]).trim());
for (const [file, id] of [["error.workflow.json", "lrErrorWorkflow01"], ["lead-router.workflow.json", "lrLeadRouterMain01"]]) {
  sh("docker", ["exec", CONTAINER, "n8n", "import:workflow", `--input=/workflows/${file}`]);
  sh("docker", ["exec", CONTAINER, "n8n", "publish:workflow", `--id=${id}`]);
  console.log(`imported + published ${file}`);
}
// A running n8n only activates newly published workflows' webhooks after a restart.
sh("docker", ["restart", CONTAINER]);
for (let i = 0; i < 60; i++) {
  try { if ((await fetch(`${N8N}/healthz/readiness`)).ok) break; } catch { /* starting */ }
  await new Promise((r) => setTimeout(r, 1000));
}
console.log(`n8n ready: webhooks at ${N8N}/webhook/lr/{form,whatsapp,email}`);
