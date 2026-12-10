// Wires the ports to adapters from configuration, once per process. Mock mode points every service at the mock
// server; real mode at the real APIs. The pipeline never knows which.
import { Redis } from "ioredis";
import type { Crm, FollowupSender, Llm, Lock, Notifier, SheetMirror } from "@lr/core";
import { ChainLlm, HttpFollowupSender, HubSpotCrm, RedisLock, RollingLimiter, SheetsMirror, SlackNotifier } from "@lr/adapters";
import { config } from "./config";
import { googleAccessToken } from "./google";
import { metrics } from "./telemetry";

export type Deps = {
  llm: Llm; crm: Crm; notifier: Notifier & { alreadyPosted?: (leadId: string) => Promise<string | null> };
  sheet: SheetMirror; sender: FollowupSender; lock: Lock; hubspotLimiter: RollingLimiter; redis: Redis;
};

let deps: Deps | undefined;
let overrides: Partial<Deps> = {};
/** Tests swap single adapters (a failing CRM, a counting notifier) without touching the rest. */
export function setDeps(o: Partial<Deps>) { overrides = o; deps = undefined; }

export function getDeps(): Deps {
  if (deps) return deps;
  const c = config();
  const redis = new Redis(c.REDIS_URL, { maxRetriesPerRequest: 3 });
  const hubspotLimiter = new RollingLimiter(redis, `${c.REDIS_PREFIX}:hubspot:window`, c.HUBSPOT_REQUESTS_PER_10S, 10_000, () => metrics.hubspotWaits.inc());
  const mock = (real: boolean, token: string) => (real ? token : "mock-token");
  const specs = c.AI_MODE === "mock" ? ["mock:mock"] : c.LLM_CHAIN.split(",").map((s) => s.trim()).filter(Boolean);
  deps = {
    redis,
    hubspotLimiter,
    lock: new RedisLock(redis),
    llm: new ChainLlm({ specs, keys: { google: c.GOOGLE_API_KEY, nvidia: c.NVIDIA_API_KEY, openrouter: c.OPENROUTER_API_KEY, mockBaseUrl: c.MOCK_BASE_URL } }),
    crm: new HubSpotCrm({ baseUrl: c.HUBSPOT_BASE_URL, token: mock(c.CRM_MODE === "hubspot", c.HUBSPOT_TOKEN), limiter: hubspotLimiter, onStatus: (st) => metrics.hubspotRequests.inc({ status: String(st) }) }),
    // Real mode talks to the real API whatever *_BASE_URL says (those point at the mocks in .env).
    notifier: new SlackNotifier({
      baseUrl: c.SLACK_MODE === "real" ? "https://slack.com/api" : c.SLACK_BASE_URL, token: mock(c.SLACK_MODE === "real", c.SLACK_BOT_TOKEN), channel: c.SLACK_CHANNEL, channelId: c.SLACK_CHANNEL_ID,
    }),
    sheet: c.SHEETS_MODE === "real"
      ? new SheetsMirror({ baseUrl: "https://sheets.googleapis.com", sheetId: c.SHEET_ID, accessToken: googleAccessToken })
      : new SheetsMirror({ baseUrl: c.SHEETS_BASE_URL, sheetId: c.SHEET_ID }),
    sender: new HttpFollowupSender({ baseUrl: c.FOLLOWUP_BASE_URL, whatsappToken: c.FOLLOWUP_MODE === "real" ? c.WHATSAPP_TOKEN : undefined, phoneNumberId: c.WHATSAPP_PHONE_NUMBER_ID }),
    ...overrides,
  };
  return deps;
}
export async function closeDeps() {
  await deps?.redis.quit().catch(() => undefined);
  deps = undefined;
}
