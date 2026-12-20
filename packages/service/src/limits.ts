// The public demo's guards, ported from ask-your-data (src/core/limits/limits.ts, src/lib/turnstile.ts).
// Counters live in the shared Redis under REDIS_PREFIX. If a limit can't be checked, the answer is "no": a failed
// check never lets a request through.
import type { RedisLite } from "@lr/adapters";
import { config, isPublicDeploy } from "./config";

export type Scope = "network" | "new-visitor" | "free-text" | "samples" | "budget";
export class LimitedError extends Error {
  constructor(readonly scope: Scope, readonly retryAfterS: number) { super(MESSAGES[scope](retryAfterS)); }
}
export class LimitsDownError extends Error {
  constructor(options?: ErrorOptions) { super("Usage limits can't be checked right now, so the demo is paused. Please try again in a few minutes.", options); }
}
const wait = (s: number) => (s < 90 ? `${s} seconds` : s < 5400 ? `${Math.ceil(s / 60)} minutes` : `${Math.round(s / 3600)} hours`);
const MESSAGES: Record<Scope, (s: number) => string> = {
  network: (s) => `Too many demo actions from your network. You can continue in ${wait(s)}.`,
  "new-visitor": (s) => `Too many new demo boards from your network. Try again in ${wait(s)}.`,
  "free-text": (s) => `You've sent the most messages of your own allowed in an hour. You can send more in ${wait(s)}, and the sample messages still work.`,
  samples: (s) => `You've sent the most sample messages allowed in an hour. You can send more in ${wait(s)}.`,
  budget: (s) => `Today's AI budget for the demo is used up, so messages of your own are off until it resets in ${wait(s)}. The sample messages still work.`,
};

/** Per network, per hour. Far above a person trying the demo, low enough to stop a script. */
export const LIMITS = { network: 60, "new-visitor": 20, "free-text": 10, samples: 30 } as const;

async function guarded<T>(fn: () => Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([fn(), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("timeout")), 3000); })]);
  } catch (e) {
    throw new LimitsDownError({ cause: e });
  } finally { clearTimeout(timer); }
}

/** A fixed one-hour window: count this request, refuse it past the limit. */
export async function hit(redis: RedisLite, scope: keyof typeof LIMITS, id: string, now = Date.now()) {
  const hour = Math.floor(now / 3_600_000);
  const key = `${config().REDIS_PREFIX}:rl:${scope}:${id}:${hour}`;
  const n = await guarded(async () => {
    const v = await redis.incrby(key, 1);
    if (v === 1) await redis.expire(key, 3700);
    return v;
  });
  if (n > LIMITS[scope]) throw new LimitedError(scope, Math.max(1, Math.ceil(((hour + 1) * 3_600_000 - now) / 1000)));
}

// ---------- the daily model budget (UTC days, the whole app) ----------
const budgetKey = (now: Date) => `${config().REDIS_PREFIX}:llm:${now.toISOString().slice(0, 10)}`;
const untilMidnight = (now: Date) => Math.ceil((Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1) - now.getTime()) / 1000);

/** Counts one model call. Throws LimitedError("budget") once the day's calls are spent. */
export async function spendLlmCall(redis: RedisLite, now = new Date()) {
  const key = budgetKey(now);
  const used = await guarded(async () => {
    const v = await redis.incrby(key, 1);
    if (v === 1) await redis.expire(key, 2 * 86_400);
    return v;
  });
  if (used > config().DAILY_LLM_CALLS) throw new LimitedError("budget", untilMidnight(now));
}

/** How much of today's budget is left, for the page (free text turns off at 0) and for refusing free text early. */
export async function budgetLeft(redis: RedisLite, now = new Date()): Promise<{ used: number; limit: number; left: number; resetsInS: number }> {
  const used = Number((await guarded(() => redis.get(budgetKey(now)))) ?? 0);
  const limit = config().DAILY_LLM_CALLS;
  return { used, limit, left: Math.max(0, limit - used), resetsInS: untilMidnight(now) };
}

// ---------- who is asking ----------
/**
 * The key a network is limited under. An IPv6 visitor usually controls a whole /64, so that is one network.
 * No address at all shares one "unknown" bucket rather than skipping the limit.
 */
export function networkKey(ip: string | undefined): string {
  if (!ip) return "unknown";
  if (!ip.includes(":")) return ip;
  const [head = "", tail = ""] = ip.toLowerCase().split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const full = ip.includes("::") ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right] : left;
  return `${full.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

/**
 * The visitor's address. Only trusted where an edge we know sets it: Vercel overwrites x-real-ip and
 * x-forwarded-for, so a visitor can't pick their own bucket. Anywhere else everyone shares one bucket.
 */
export function clientIp(req: Request, env: Record<string, string | undefined> = process.env): string | undefined {
  if (!env.VERCEL_ENV && env.TRUST_PROXY_IP !== "1") return undefined;
  return req.headers.get("x-real-ip") ?? req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? undefined;
}

// ---------- Cloudflare Turnstile ----------
/** Cloudflare's published always-pass test secret (developers.cloudflare.com/turnstile/troubleshooting/testing/). */
export const TURNSTILE_TEST_SECRET = "1x0000000000000000000000000000000AA";
/** Whether this deploy runs the bot check: always on a public deploy, locally only with the test switch. */
export const humanCheckOn = () => isPublicDeploy(process.env) || config().NEXT_PUBLIC_TURNSTILE_TEST === "1";

/** Without a secret configured (local) the check is skipped; a public deploy requires one (config.ts). */
export async function humanCheck(token: unknown, ip?: string): Promise<"ok" | "failed" | "unavailable"> {
  const secret = config().NEXT_PUBLIC_TURNSTILE_TEST === "1" ? TURNSTILE_TEST_SECRET : config().TURNSTILE_SECRET_KEY;
  if (!secret) return "ok";
  if (typeof token !== "string" || !token || token.length > 2048) return "failed";
  try {
    const body = new URLSearchParams({ secret, response: token, ...(ip ? { remoteip: ip } : {}) });
    const r = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body, signal: AbortSignal.timeout(5000) });
    return ((await r.json()) as { success?: boolean }).success ? "ok" : "failed";
  } catch {
    return "unavailable"; // a failed check isn't a "no": the visitor is told to try again
  }
}
