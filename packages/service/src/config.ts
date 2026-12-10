// Every setting the service needs, read once and checked. Names and reasons only in errors, never values.
import { z } from "zod";

const Env = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: z.url(),
  REDIS_URL: z.string().default("redis://localhost:6393"),
  REDIS_PREFIX: z.string().regex(/^[a-z0-9:-]{1,40}$/).default("lr"), // the Redis database is shared with other demos
  QUEUE_BACKEND: z.enum(["bullmq", "qstash"]).default("bullmq"),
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
  NVIDIA_API_KEY: z.string().default(""),
  OPENROUTER_API_KEY: z.string().default(""),

  // ---- CRM ----
  CRM_MODE: z.enum(["mock", "hubspot"]).default("mock"),
  HUBSPOT_BASE_URL: z.string().default("http://localhost:4010/hubspot"),
  HUBSPOT_TOKEN: z.string().default(""),
  HUBSPOT_REQUESTS_PER_10S: z.coerce.number().int().min(1).max(100).default(90),
  /** batch: worker loops send up to 100 leads in 3 requests. inline: each lead syncs on its own (serverless). */
  CRM_SYNC: z.enum(["batch", "inline"]).default("batch"),

  // ---- Slack, Sheets, follow-ups ----
  SLACK_MODE: z.enum(["mock", "real"]).default("mock"),
  SLACK_BASE_URL: z.string().default("http://localhost:4010/slack/api"),
  SLACK_BOT_TOKEN: z.string().default(""),
  SLACK_CHANNEL: z.string().default("#lead-router-demo"),
  SHEETS_MODE: z.enum(["mock", "real"]).default("mock"),
  SHEETS_BASE_URL: z.string().default("http://localhost:4010/sheets"),
  SHEET_ID: z.string().default("lead-router-mock"),
  FOLLOWUP_MODE: z.enum(["mock", "real"]).default("mock"),
  FOLLOWUP_BASE_URL: z.string().default("http://localhost:4010"),
  FOLLOWUP_UNIT_SECONDS: z.coerce.number().positive().default(86400),
  WHATSAPP_TOKEN: z.string().default(""),
  WHATSAPP_PHONE_NUMBER_ID: z.string().default(""),
});
export type Config = z.infer<typeof Env>;

export function parseConfig(env: Record<string, string | undefined>): Config {
  // A blank line in .env (`SHEET_ID=`) means "not set", so the default applies.
  const r = Env.safeParse(Object.fromEntries(Object.entries(env).filter(([, v]) => v !== "")));
  if (!r.success) throw new Error("Bad configuration: " + r.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; "));
  const c = r.data;
  // Strict checks for anything reachable by the public. NODE_ENV=production alone isn't that: local Docker and kind
  // runs are production builds too, and the load tests need the sandbox header there.
  if (isPublicDeploy(env)) {
    if (c.ALLOW_SANDBOX_HEADER === "1") throw new Error("Bad configuration: ALLOW_SANDBOX_HEADER must be 0 in production");
    for (const k of ["WHATSAPP_APP_SECRET", "WHATSAPP_VERIFY_TOKEN"] as const) {
      if (c[k].startsWith("local-only")) throw new Error(`Bad configuration: ${k} is the local default`);
    }
    if (!c.INTAKE_TOKEN) throw new Error("Bad configuration: INTAKE_TOKEN is required in production");
  }
  return c;
}

/** Vercel (any environment, previews included) or a deployment that says so with DEPLOY_ENV=public. */
export function isPublicDeploy(env: Record<string, string | undefined>): boolean {
  return !!env.VERCEL_ENV || env.DEPLOY_ENV === "public";
}

let cached: Config | undefined;
export const config = () => (cached ??= parseConfig(process.env));
