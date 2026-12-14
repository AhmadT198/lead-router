// `tsx scripts/vercel-setup.ts [publicBaseUrl]`: creates (or reuses) the Vercel project "lead-router" and sets its
// production environment through Vercel's REST API, with the CLI's own login. Values come from files and are never
// printed: the shared Upstash, QStash and Postgres settings from ../ops-agent/.env.prod, the model keys from
// ../ask-your-data/.env, its Turnstile keys from ../ask-your-data/.env.prod. Secrets that belong to this app alone are
// made here once, kept in .env.prod (gitignored, mode 600), and reused on the next run.
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";

const root = new URL("..", import.meta.url).pathname;
const read = (path: string) => Object.fromEntries(
  readFileSync(path, "utf8").split("\n").filter((l) => /^[A-Z0-9_]+=/.test(l))
    .map((l) => { const i = l.indexOf("="); return [l.slice(0, i), l.slice(i + 1).trim().replace(/^["']|["']$/g, "")]; }),
) as Record<string, string>;
const need = (env: Record<string, string>, k: string, from: string) => { if (!env[k]) throw new Error(`${k} missing in ${from}`); return env[k]; };

const ops = read(`${root}../ops-agent/.env.prod`);
const ayd = read(`${root}../ask-your-data/.env`);
const aydProd = read(`${root}../ask-your-data/.env.prod`);

// Secrets of this app: made once, kept in .env.prod.
const ownPath = `${root}.env.prod`;
const own = existsSync(ownPath) ? read(ownPath) : {};
const made: string[] = [];
for (const [k, bytes] of [["CRON_SECRET", 32], ["ADMIN_TOKEN", 24], ["INTAKE_TOKEN", 24], ["WHATSAPP_APP_SECRET", 24], ["WHATSAPP_VERIFY_TOKEN", 16]] as const) {
  if (!own[k]) { own[k] = randomBytes(bytes).toString("base64url"); made.push(k); }
}
writeFileSync(ownPath, Object.entries(own).map(([k, v]) => `${k}=${v}`).join("\n") + "\n", { mode: 0o600 });

// The session pooler (5432): the transaction pooler may drop the search_path startup option the raw SQL relies on.
const db = new URL(need(ops, "DATABASE_URL_DIRECT", "ops-agent/.env.prod"));
db.searchParams.set("schema", "lead_router");
if (!db.searchParams.get("sslmode")) db.searchParams.set("sslmode", "require");

const publicBase = process.argv[2] ?? "";
const env: Record<string, string> = {
  DATABASE_URL: db.toString(), DB_POOL_MAX: "3",
  REDIS_CLIENT: "rest", REDIS_PREFIX: "lr",
  UPSTASH_REDIS_REST_URL: need(ops, "UPSTASH_REDIS_REST_URL", "ops-agent"), UPSTASH_REDIS_REST_TOKEN: need(ops, "UPSTASH_REDIS_REST_TOKEN", "ops-agent"),
  QUEUE_BACKEND: "qstash", QSTASH_URL: need(ops, "QSTASH_URL", "ops-agent"), QSTASH_TOKEN: need(ops, "QSTASH_TOKEN", "ops-agent"),
  QSTASH_CURRENT_SIGNING_KEY: need(ops, "QSTASH_CURRENT_SIGNING_KEY", "ops-agent"), QSTASH_NEXT_SIGNING_KEY: need(ops, "QSTASH_NEXT_SIGNING_KEY", "ops-agent"),
  QSTASH_RETRIES: "2",
  AI_MODE: "recorded", GOOGLE_API_KEY: need(ayd, "GOOGLE_API_KEY", "ask-your-data/.env"), NVIDIA_API_KEY: need(ayd, "NVIDIA_API_KEY", "ask-your-data/.env"),
  DAILY_LLM_CALLS: "300", OUTBOUND: "record", METRICS: "0",
  TURNSTILE_SECRET_KEY: need(aydProd, "TURNSTILE_SECRET_KEY", "ask-your-data/.env.prod"),
  NEXT_PUBLIC_TURNSTILE_SITE_KEY: need(aydProd, "NEXT_PUBLIC_TURNSTILE_SITE_KEY", "ask-your-data/.env.prod"),
  CRON_SECRET: own.CRON_SECRET!, ADMIN_TOKEN: own.ADMIN_TOKEN!, INTAKE_TOKEN: own.INTAKE_TOKEN!,
  WHATSAPP_APP_SECRET: own.WHATSAPP_APP_SECRET!, WHATSAPP_VERIFY_TOKEN: own.WHATSAPP_VERIFY_TOKEN!,
  ...(publicBase ? { PUBLIC_BASE_URL: publicBase } : {}),
};

// ---- Vercel API, with the CLI's login ----
const auth = JSON.parse(readFileSync(`${homedir()}/.local/share/com.vercel.cli/auth.json`, "utf8")) as { token: string };
const teamId = (JSON.parse(readFileSync(`${root}../ask-your-data/.vercel/project.json`, "utf8")) as { orgId: string }).orgId;
async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(`https://api.vercel.com${path}${path.includes("?") ? "&" : "?"}teamId=${teamId}`, {
    method, headers: { authorization: `Bearer ${auth.token}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`${method} ${path.split("?")[0]}: ${r.status} ${text.slice(0, 300)}`);
  return (text ? JSON.parse(text) : {}) as T;
}

type Project = { id: string; name: string; rootDirectory: string | null };
let project: Project;
try {
  project = await api<Project>("GET", "/v9/projects/lead-router");
  console.log("project exists: lead-router");
} catch {
  project = await api<Project>("POST", "/v11/projects", { name: "lead-router", framework: "nextjs", rootDirectory: "apps/web" });
  console.log("project created: lead-router");
}
if (project.rootDirectory !== "apps/web") await api("PATCH", `/v9/projects/${project.id}`, { rootDirectory: "apps/web" });
await api("PATCH", `/v9/projects/${project.id}`, { nodeVersion: "22.x", sourceFilesOutsideRootDirectory: true });

// Upsert every variable for production; sensitive ones can't be read back from the dashboard.
const publicNames = new Set(["NEXT_PUBLIC_TURNSTILE_SITE_KEY", "QUEUE_BACKEND", "REDIS_CLIENT", "REDIS_PREFIX", "AI_MODE", "OUTBOUND", "METRICS", "DAILY_LLM_CALLS", "DB_POOL_MAX", "QSTASH_RETRIES", "PUBLIC_BASE_URL"]);
await api("POST", `/v10/projects/${project.id}/env?upsert=true`, Object.entries(env).map(([key, value]) => ({
  key, value, target: ["production"], type: publicNames.has(key) ? "plain" : "sensitive",
})));
console.log(`env set (${Object.keys(env).length}): ${Object.keys(env).join(", ")}`);
if (made.length) console.log(`new secrets made and saved in .env.prod: ${made.join(", ")}`);
// The link the CLI needs to deploy from a clean export of the repo.
console.log(`link: ${JSON.stringify({ projectId: project.id, orgId: teamId })}`.replace(/"orgId":"[^"]+"/, '"orgId":"…"'));
writeFileSync(`${root}.logs/vercel-project.json`, JSON.stringify({ projectId: project.id, orgId: teamId }), { mode: 0o600 });
