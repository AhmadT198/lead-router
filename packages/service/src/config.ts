// Every setting the service needs, read once and checked. Names and reasons only in errors, never values.
import { z } from "zod";

const Env = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: z.url(),
  REDIS_URL: z.string().default("redis://localhost:6393"),
  REDIS_PREFIX: z.string().regex(/^[a-z0-9:-]{1,40}$/).default("lr"), // the Redis database is shared with other demos
  /** tcp: ioredis on REDIS_URL. rest: Upstash's REST API (Vercel, where only the shared database's REST endpoint is used). */
  REDIS_CLIENT: z.enum(["tcp", "rest"]).default("tcp"),
  UPSTASH_REDIS_REST_URL: z.string().default(""),
  UPSTASH_REDIS_REST_TOKEN: z.string().default(""),
  QUEUE_BACKEND: z.enum(["bullmq", "qstash"]).default("bullmq"),
  // QStash (serverless): jobs are HTTP callbacks to PUBLIC_BASE_URL/api/jobs/<name>. Locally the qstash-dev container.
  QSTASH_URL: z.string().default("http://127.0.0.1:8082"),
  QSTASH_TOKEN: z.string().default(""),
  QSTASH_CURRENT_SIGNING_KEY: z.string().default(""),
  QSTASH_NEXT_SIGNING_KEY: z.string().default(""),
  QSTASH_RETRIES: z.coerce.number().int().min(0).max(5).default(2),
  /** Where QStash calls back. From the qstash-dev container: http://host.docker.internal:3000. */
  PUBLIC_BASE_URL: z.string().default("http://localhost:3000"),
  /** Bearer token for cron-style endpoints (the Gmail poll, the sweeper). */
  CRON_SECRET: z.string().default(""),
  /** Opens /admin (dead letters, Replay, counters). Empty: open locally, refused on a public deploy. */
  ADMIN_TOKEN: z.string().default(""),
  DEFAULT_TENANT_SLUG: z.string().default("pixel-pine"),
  WHATSAPP_APP_SECRET: z.string().min(16),
  WHATSAPP_VERIFY_TOKEN: z.string().min(8),
  /** Bearer token the email intake requires (the Gmail poller and tests send it). Empty: no check (local only). */
  INTAKE_TOKEN: z.string().default(""),
  /** Lets a caller pick its sandbox with the x-lr-sandbox header: the test suite and load tests. Never in production. */
  ALLOW_SANDBOX_HEADER: z.enum(["0", "1"]).default("0"),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(200).default(10),
  JOB_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(3),

  // ---- AI ----
  AI_MODE: z.enum(["mock", "live", "recorded"]).default("mock"),
  MOCK_BASE_URL: z.string().default("http://localhost:4010"),
  LLM_CHAIN: z.string().default("google:gemini-3.5-flash-lite,nvidia:nvidia/nemotron-3.5-lightning-30b-a3b"),
  GOOGLE_API_KEY: z.string().default(""),
  // vertex:<model> in LLM_CHAIN: Gemini through Google Cloud, billed after use. Signs in with the service-account file
  // named by GOOGLE_APPLICATION_CREDENTIALS (read by Google's library itself).
  GOOGLE_VERTEX_PROJECT: z.string().default(""),
  GOOGLE_VERTEX_LOCATION: z.string().default("global"),
  NVIDIA_API_KEY: z.string().default(""),
  OPENROUTER_API_KEY: z.string().default(""),
  /** Model calls per UTC day for the whole app (live and recorded modes; the mock costs nothing). */
  DAILY_LLM_CALLS: z.coerce.number().int().min(0).default(300),

  // ---- The public demo ----
  /** Cloudflare Turnstile: a new demo visitor passes it once. Empty: no check (local). Required on a public deploy. */
  TURNSTILE_SECRET_KEY: z.string().default(""),
  /**
   * Local only: "1" runs the bot check here too, with Cloudflare's published test keys (they always pass, on any
   * host, and accept only their dummy token). The real keys stay as they are. Refused on a public deploy.
   */
  NEXT_PUBLIC_TURNSTILE_TEST: z.enum(["0", "1"]).default("0"),
  /**
   * services: leads go to the configured CRM, Slack, Sheets and follow-up sender (real or the mock server).
   * record: nothing leaves the app. The CRM is the CrmMirror table and the alerts, sheet rows and follow-ups are
   * only recorded in the outbox, as the board shows them. A public deploy uses record until real accounts exist.
   */
  OUTBOUND: z.enum(["services", "record"]).default("services"),

  // ---- CRM ----
  CRM_MODE: z.enum(["mock", "hubspot"]).default("mock"),
  HUBSPOT_BASE_URL: z.string().default("http://localhost:4010/hubspot"),
  HUBSPOT_TOKEN: z.string().default(""),
  HUBSPOT_REQUESTS_PER_10S: z.coerce.number().int().min(1).max(100).default(90),
  // Where a new Deal starts (HubSpot ids; `pnpm hubspot:setup` prints the account's). Defaults: HubSpot's own.
  HUBSPOT_PIPELINE: z.string().default("default"),
  HUBSPOT_DEALSTAGE: z.string().default("appointmentscheduled"),
  // Currencies the HubSpot account has turned on (Settings → Account defaults → Currencies). HubSpot rejects a Deal in any
  // other currency, and apps can't read this list, so it's set here. A budget in another currency goes in the description.
  HUBSPOT_CURRENCIES: z.string().default("USD").transform((s) => s.split(",").map((x) => x.trim().toUpperCase()).filter(Boolean)),
  // A message after this many quiet days opens a new Deal for the same person; within it, the current Deal is updated.
  DEAL_GAP_DAYS: z.coerce.number().min(1).max(365).default(14),
  /** batch: worker loops send up to 100 leads in 3 requests. inline: each lead syncs on its own (serverless). */
  CRM_SYNC: z.enum(["batch", "inline"]).default("batch"),

  // ---- Slack, Sheets, follow-ups ----
  /**
   * inline: each lead's own job posts its alert and its sheet row. batch: the job only queues them and worker loops
   * send them at the pace Slack (about one post a second per channel) and Google (60 writes a minute) accept, so a
   * burst of leads isn't held up by either. Needs a worker.
   */
  SLACK_SHEET_SYNC: z.enum(["inline", "batch"]).default("inline"),
  SLACK_MS_PER_ALERT: z.coerce.number().int().min(0).default(1100),
  SHEET_MS_PER_APPEND: z.coerce.number().int().min(0).default(1500),
  /** Load tests: keep each HubSpot answer's time and status in Redis, so a run can report its real peak and 429s. */
  HUBSPOT_CALL_LOG: z.enum(["0", "1"]).default("0"),
  SLACK_MODE: z.enum(["mock", "real"]).default("mock"),
  SLACK_BASE_URL: z.string().default("http://localhost:4010/slack/api"),
  SLACK_BOT_TOKEN: z.string().default(""),
  SLACK_CHANNEL: z.string().default("#lead-router-demo"),
  /** The channel's ID (C0…), for reading history when reconciling. Optional: learned from the first post. */
  SLACK_CHANNEL_ID: z.string().default(""),
  SHEETS_MODE: z.enum(["mock", "real"]).default("mock"),
  SHEETS_BASE_URL: z.string().default("http://localhost:4010/sheets"),
  SHEET_ID: z.string().default("lead-router-mock"),
  FOLLOWUP_MODE: z.enum(["mock", "real"]).default("mock"),
  FOLLOWUP_BASE_URL: z.string().default("http://localhost:4010"),
  FOLLOWUP_UNIT_SECONDS: z.coerce.number().positive().default(86400),
  /** Outside the demo: "auto" sends follow-ups on schedule, "approval" holds each until a person approves it. (Demo boards pick their own.) */
  FOLLOWUP_SEND_MODE: z.enum(["auto", "approval"]).default("auto"),
  WHATSAPP_TOKEN: z.string().default(""),
  /** With FOLLOWUP_MODE=real, the only recipients (E.164 phones or emails, comma-separated) a real follow-up may go to. */
  FOLLOWUP_REAL_ALLOWLIST: z.string().default(""),
  // ---- Google (Sheets and the Gmail poll): one OAuth client, one refresh token from `pnpm google:auth` ----
  GOOGLE_OAUTH_CLIENT_ID: z.string().default(""),
  GOOGLE_OAUTH_CLIENT_SECRET: z.string().default(""),
  GOOGLE_REFRESH_TOKEN: z.string().default(""),
  GOOGLE_TOKEN_URL: z.string().default("https://oauth2.googleapis.com/token"),
  GMAIL_MODE: z.enum(["mock", "real"]).default("mock"),
  GMAIL_BASE_URL: z.string().default("http://localhost:4010/gmail"),
  GMAIL_LABEL: z.string().default("Leads"),
  WHATSAPP_PHONE_NUMBER_ID: z.string().default(""),
  // ---- Observability (tracing reads OTEL_EXPORTER_OTLP_ENDPOINT itself, see tracing.ts) ----
  /** The web app's /api/metrics: off by default (on Vercel each instance would report only itself). */
  METRICS: z.enum(["0", "1"]).default("0"),
  /** The worker's /metrics port; 0 turns it off. */
  METRICS_PORT: z.coerce.number().int().min(0).max(65535).default(9464),
});
export type Config = z.infer<typeof Env>;

/** The qstash-dev server's fixed signing keys (public, in Upstash's local-development docs). */
const QSTASH_DEV_KEYS = new Set(["sig_7kYjw48mhY7kAjqNGcy6cr29RJ6r", "sig_5ZB6DVzB1wjE8S6rZ7eenA8Pdnhs"]);

export function parseConfig(env: Record<string, string | undefined>): Config {
  // A blank line in .env (`SHEET_ID=`) means "not set", so the default applies.
  const given = Object.fromEntries(Object.entries(env).filter(([, v]) => v !== ""));
  // On QStash there is no long-running worker to run the HubSpot batcher, so each lead syncs on its own.
  if (given.QUEUE_BACKEND === "qstash" && !given.CRM_SYNC) given.CRM_SYNC = "inline";
  const r = Env.safeParse(given);
  if (!r.success) throw new Error("Bad configuration: " + r.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; "));
  const c = r.data;
  if (c.QUEUE_BACKEND === "qstash" && c.CRM_SYNC === "batch") throw new Error("Bad configuration: CRM_SYNC=batch needs a worker; with QUEUE_BACKEND=qstash use inline");
  if (c.QUEUE_BACKEND === "qstash" && c.SLACK_SHEET_SYNC === "batch") throw new Error("Bad configuration: SLACK_SHEET_SYNC=batch needs a worker; with QUEUE_BACKEND=qstash use inline");
  // Strict checks for anything reachable by the public. NODE_ENV=production alone isn't that: local Docker and kind
  // runs are production builds too, and the load tests need the sandbox header there.
  if (isPublicDeploy(env)) {
    if (c.ALLOW_SANDBOX_HEADER === "1") throw new Error("Bad configuration: ALLOW_SANDBOX_HEADER must be 0 in production");
    // /api/metrics has no login and each scrape queries Postgres and Redis: never on a public deploy.
    if (c.METRICS === "1") throw new Error("Bad configuration: METRICS must be 0 on a public deploy");
    for (const k of ["WHATSAPP_APP_SECRET", "WHATSAPP_VERIFY_TOKEN"] as const) {
      if (c[k].startsWith("local-only")) throw new Error(`Bad configuration: ${k} is the local default`);
    }
    if (!c.TURNSTILE_SECRET_KEY) throw new Error("Bad configuration: TURNSTILE_SECRET_KEY is required on a public deploy");
    if (c.NEXT_PUBLIC_TURNSTILE_TEST === "1") throw new Error("Bad configuration: NEXT_PUBLIC_TURNSTILE_TEST is for local testing only");
    if (c.OUTBOUND !== "record") throw new Error("Bad configuration: OUTBOUND must be record on a public deploy (visitors' leads must not reach real services)");
    if (c.AI_MODE === "mock") throw new Error("Bad configuration: AI_MODE=mock needs the local mock server; use recorded on a public deploy");
    if (c.REDIS_CLIENT === "rest" && !(c.UPSTASH_REDIS_REST_URL && c.UPSTASH_REDIS_REST_TOKEN)) throw new Error("Bad configuration: REDIS_CLIENT=rest needs UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN");
    if (!c.INTAKE_TOKEN) throw new Error("Bad configuration: INTAKE_TOKEN is required in production");
    if (c.ADMIN_TOKEN.length < 24) throw new Error("Bad configuration: ADMIN_TOKEN must be a random value of 24+ characters on a public deploy");
    if (c.CRON_SECRET.length < 32 || c.CRON_SECRET.startsWith("local-only")) throw new Error("Bad configuration: CRON_SECRET must be a random value of 32+ characters in production");
    if (c.QUEUE_BACKEND === "qstash") {
      // With the qstash-dev keys (published by Upstash) anyone could sign a job call, e.g. send a follow-up early.
      for (const k of ["QSTASH_CURRENT_SIGNING_KEY", "QSTASH_NEXT_SIGNING_KEY"] as const) {
        if (!c[k] || QSTASH_DEV_KEYS.has(c[k])) throw new Error(`Bad configuration: ${k} must be the real QStash signing key in production`);
      }
      if (!c.QSTASH_TOKEN) throw new Error("Bad configuration: QSTASH_TOKEN is required with QUEUE_BACKEND=qstash");
    }
  }
  return c;
}

/** Vercel (any environment, previews included) or a deployment that says so with DEPLOY_ENV=public. */
export function isPublicDeploy(env: Record<string, string | undefined>): boolean {
  return !!env.VERCEL_ENV || env.DEPLOY_ENV === "public";
}

let cached: Config | undefined;
export const config = () => (cached ??= parseConfig(process.env));
/** Tests that change process.env (a public deploy, a Turnstile key) read the configuration again. */
export function resetConfig() { cached = undefined; }
