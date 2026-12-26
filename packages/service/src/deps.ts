// Wires the ports to adapters from configuration, once per process. Mock mode points every service at the mock
// server; real mode at the real APIs. The pipeline never knows which.
import { Redis } from "ioredis";
import type { Crm, FollowupSender, Llm, Lock, Notifier, SheetMirror } from "@lr/core";
import {
  ChainLlm, HttpFollowupSender, HubSpotCrm, RedisLock, RollingLimiter, SheetsMirror, SlackNotifier, restRedis, tcpRedis, type RedisLite,
} from "@lr/adapters";
import { config } from "./config";
import { googleAccessToken } from "./google";
import { spendLlmCall } from "./limits";
import { RecordedLlm } from "./recorded";
import { allowlisted, MirrorCrm, recordedNotifier, recordedSender, recordedSheet } from "./standins";
import { metrics } from "./telemetry";

export type Deps = {
  llm: Llm; crm: Crm; notifier: Notifier & { alreadyPosted?: (leadId: string, since?: Date) => Promise<string | null> };
  sheet: SheetMirror; sender: FollowupSender; lock: Lock; hubspotLimiter: RollingLimiter; slackPace: RollingLimiter; sheetPace: RollingLimiter; redis: RedisLite;
};

/** time-status-random, one list entry per HubSpot answer; kept a day. Never fails the call it logs. */
const logCall = (r: RedisLite, key: string, status: number) =>
  r.eval("local t = redis.call('TIME') redis.call('RPUSH', KEYS[1], t[1] * 1000 + math.floor(t[2] / 1000) .. ':' .. ARGV[1]) return redis.call('EXPIRE', KEYS[1], 86400)", [key], [status]).catch(() => undefined);

let deps: Deps | undefined;
let overrides: Partial<Deps> = {};
/** Tests swap single adapters (a failing CRM, a counting notifier) without touching the rest. */
export function setDeps(o: Partial<Deps>) { overrides = o; deps = undefined; }

export function getDeps(): Deps {
  if (deps) return deps;
  const c = config();
  const redis = c.REDIS_CLIENT === "rest"
    ? restRedis(c.UPSTASH_REDIS_REST_URL, c.UPSTASH_REDIS_REST_TOKEN)
    : tcpRedis(new Redis(c.REDIS_URL, { maxRetriesPerRequest: 3 }));
  const hubspotLimiter = new RollingLimiter(redis, `${c.REDIS_PREFIX}:hubspot:window`, c.HUBSPOT_REQUESTS_PER_10S, 10_000, () => metrics.hubspotWaits.inc());
  const mock = (real: boolean, token: string) => (real ? token : "mock-token");
  const specs = c.AI_MODE === "mock" ? ["mock:mock"] : c.LLM_CHAIN.split(",").map((s) => s.trim()).filter(Boolean);
  // Live models count against the daily budget, every model tried; the mock costs nothing.
  const chain = new ChainLlm({
    specs, keys: { google: c.GOOGLE_API_KEY, nvidia: c.NVIDIA_API_KEY, openrouter: c.OPENROUTER_API_KEY, mockBaseUrl: c.MOCK_BASE_URL, vertex: { project: c.GOOGLE_VERTEX_PROJECT, location: c.GOOGLE_VERTEX_LOCATION } },
    beforeCall: c.AI_MODE === "mock" ? undefined : () => spendLlmCall(redis),
  });
  deps = {
    redis,
    hubspotLimiter,
    slackPace: new RollingLimiter(redis, `${c.REDIS_PREFIX}:slack:pace`, 1, Math.max(1, c.SLACK_MS_PER_ALERT)),
    sheetPace: new RollingLimiter(redis, `${c.REDIS_PREFIX}:sheet:pace`, 1, Math.max(1, c.SHEET_MS_PER_APPEND)),
    lock: new RedisLock(redis),
    // recorded: the replies recorded for the sample messages, then the live chain for anything else.
    llm: c.AI_MODE === "recorded" ? new RecordedLlm(chain) : chain,
    crm: new HubSpotCrm({ baseUrl: c.CRM_MODE === "hubspot" ? "https://api.hubapi.com" : c.HUBSPOT_BASE_URL, token: mock(c.CRM_MODE === "hubspot", c.HUBSPOT_TOKEN), limiter: hubspotLimiter, pipeline: c.HUBSPOT_PIPELINE, dealstage: c.HUBSPOT_DEALSTAGE, currencies: c.HUBSPOT_CURRENCIES, onStatus: (st) => { metrics.hubspotRequests.inc({ status: String(st) }); if (c.HUBSPOT_CALL_LOG === "1") void logCall(redis, `${c.REDIS_PREFIX}:hubspot:log`, st); } }),
    // Real mode talks to the real API whatever *_BASE_URL says (those point at the mocks in .env).
    notifier: new SlackNotifier({
      baseUrl: c.SLACK_MODE === "real" ? "https://slack.com/api" : c.SLACK_BASE_URL, token: mock(c.SLACK_MODE === "real", c.SLACK_BOT_TOKEN), channel: c.SLACK_CHANNEL, channelId: c.SLACK_CHANNEL_ID,
    }),
    sheet: c.SHEETS_MODE === "real"
      ? new SheetsMirror({ baseUrl: "https://sheets.googleapis.com", sheetId: c.SHEET_ID, accessToken: googleAccessToken })
      : new SheetsMirror({ baseUrl: c.SHEETS_BASE_URL, sheetId: c.SHEET_ID }),
    sender: c.FOLLOWUP_MODE === "real"
      ? allowlisted(new HttpFollowupSender({ baseUrl: c.FOLLOWUP_BASE_URL, whatsappToken: c.WHATSAPP_TOKEN, phoneNumberId: c.WHATSAPP_PHONE_NUMBER_ID }), c.FOLLOWUP_REAL_ALLOWLIST)
      : new HttpFollowupSender({ baseUrl: c.FOLLOWUP_BASE_URL, phoneNumberId: c.WHATSAPP_PHONE_NUMBER_ID }),
    ...overrides,
  };
  return deps;
}
export type Outbound = { crm: Crm; notifier: Deps["notifier"]; sheet: SheetMirror; sender: FollowupSender };

/** The services one lead's side effects go to: the configured ones, or with OUTBOUND=record the in-app stand-ins. */
export function outbound(scope: { tenantId: string; sandboxId: string }): Outbound {
  if (config().OUTBOUND === "record") {
    return { crm: overrides.crm ?? new MirrorCrm(scope), notifier: recordedNotifier, sheet: recordedSheet, sender: recordedSender };
  }
  const d = getDeps();
  return { crm: d.crm, notifier: d.notifier, sheet: d.sheet, sender: d.sender };
}

export async function closeDeps() {
  await deps?.redis.quit().catch(() => undefined);
  deps = undefined;
}
