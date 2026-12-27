// The public deploy's guards (DEPLOY_ENV=public, the same switch Vercel's VERCEL_ENV flips):
//   - a new visitor passes Turnstile once (Cloudflare's published test keys: one always passes, one always fails);
//     a hand-made cookie for a board that was never made counts as a new visitor
//   - per-network hourly limits; 3 leads of the visitor's own a day, 10 per network
//   - free text is refused once the day's model budget is spent; samples (recorded answers) still work
//   - OUTBOUND=record: a lead reaches no outside service; the CRM is the CrmMirror table
//   - the follow-up allowlist, the nightly cleanup, the form intake's token, QStash demo boards queue no follow-ups
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { FollowupSender, InboundMessage, LeadExtraction } from "@lr/core";
import { parseForm } from "@lr/core";
import { closeDb, db } from "@lr/db";
import fixtures from "../../../fixtures/demo-samples.json" with { type: "json" };
import {
  cleanupGet, cleanupSandboxes, closeDeps, closeQueue, clearSandbox, defaultTenant, demoReplyPost, demoResetPost, demoSendPost, demoSkipPost, demoStateGet, formPost, getDeps, intake,
  config, resetConfig, runLead, SANDBOX_COOKIE, sendFollowup, setDeps,
} from "../src";
import { LIMITS, LimitedError, networkKey, OWN_PER_NETWORK, OWN_PER_VISITOR, ownLeft, reserveOwn, spendLlmCall } from "../src/limits";
import { recordingFor } from "../src/recorded";
import { allowlisted, NotAllowed } from "../src/standins";

const PASS = "1x0000000000000000000000000000000AA"; // Cloudflare's always-passes test secret
const FAIL = "2x0000000000000000000000000000000AA"; // always fails
const TOKEN = "XXXX.DUMMY.TOKEN.XXXX"; // the token the test keys accept

const PUBLIC_ENV: Record<string, string> = {
  DEPLOY_ENV: "public", TRUST_PROXY_IP: "1", TURNSTILE_SECRET_KEY: PASS, OUTBOUND: "record", AI_MODE: "recorded",
  WHATSAPP_APP_SECRET: "test-app-secret-0123456789", WHATSAPP_VERIFY_TOKEN: "test-verify-token", INTAKE_TOKEN: "test-intake-token-0123456789",
  ADMIN_TOKEN: "test-admin-token-0123456789abcdef", CRON_SECRET: "test-cron-secret-0123456789abcdef0123456789", METRICS: "0", ALLOW_SANDBOX_HEADER: "0",
  DAILY_LLM_CALLS: "300",
  // Messages of your own need a model key to be accepted at all; CI has none, so a placeholder stands in.
  GOOGLE_API_KEY: process.env.GOOGLE_API_KEY || "placeholder-not-a-real-key",
};
const saved: Record<string, string | undefined> = {};
function useEnv(e: Record<string, string>) {
  for (const [k, v] of Object.entries(e)) { if (!(k in saved)) saved[k] = process.env[k]; process.env[k] = v; }
  resetConfig();
}
function restoreEnv() {
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  resetConfig();
}

const answers = new Map((fixtures.leads as { message: { body: string }; extraction?: LeadExtraction }[]).filter((f) => f.extraction).map((f) => [f.message.body, f.extraction!]));
const llmCalls: string[] = [];
const testLlm = { async extract(m: InboundMessage) { llmCalls.push(m.body); return { value: answers.get(m.body)!, model: "test:fixed" }; } };

const made: string[] = [];
let ipN = 0;
const run = Math.floor(Math.random() * 0xffff).toString(16);
const freshIp = () => `2001:db8:${run}:${++ipN}::1`; // documentation prefix; each test (and each run) its own /64
const BASE = "http://localhost:3000/api/demo";
const cookieOf = (r: Response) => {
  const c = r.headers.get("set-cookie")?.match(new RegExp(`${SANDBOX_COOKIE}=([^;]+)`))?.[1];
  if (c) made.push(c);
  return c;
};
const send = (body: object, o: { cookie?: string; ip: string }) =>
  demoSendPost(new Request(`${BASE}/send`, {
    method: "POST", body: JSON.stringify({ submissionId: crypto.randomUUID(), channel: "whatsapp", ...body }),
    headers: { "content-type": "application/json", "x-real-ip": o.ip, ...(o.cookie ? { cookie: `${SANDBOX_COOKIE}=${o.cookie}` } : {}) },
  }));
const stateOf = async (cookie: string | undefined, ip: string) =>
  (await (await demoStateGet(new Request(`${BASE}/state`, { headers: { "x-real-ip": ip, ...(cookie ? { cookie: `${SANDBOX_COOKIE}=${cookie}` } : {}) } }))).json()) as
    { needsHumanCheck: boolean; hasBoard: boolean; recordOnly: boolean; freeText: boolean; budget: { left: number } | null };

beforeAll(() => { useEnv(PUBLIC_ENV); setDeps({ llm: testLlm }); });
afterEach(() => { vi.restoreAllMocks(); });
afterAll(async () => {
  for (const s of made) await clearSandbox(s).catch(() => undefined);
  await closeDeps();
  await closeQueue();
  restoreEnv();
  await closeDb();
});

describe("the bot check on a local machine (NEXT_PUBLIC_TURNSTILE_TEST=1)", () => {
  it("runs with Cloudflare's test keys: a message of your own is locked until it passes, then opens", async () => {
    // Local: not a public deploy, the real secret left in place, only the test switch on.
    useEnv({ DEPLOY_ENV: "local", TURNSTILE_SECRET_KEY: "the-real-secret-stays-unused", NEXT_PUBLIC_TURNSTILE_TEST: "1" });
    try {
      const ip = freshIp();
      const before = (await stateOf(undefined, ip)) as Awaited<ReturnType<typeof stateOf>> & { freeTextCode: string };
      expect([before.needsHumanCheck, before.freeText, before.freeTextCode]).toEqual([true, false, "turnstile"]);
      const none = await send({ phone: "+1 555 0100 991", text: "We need a booking site." }, { ip });
      expect(none.status).toBe(403); // no token, no board
      const ok = await send({ presetId: "D01", turnstile: TOKEN }, { ip }); // the test secret accepts the dummy token
      expect(ok.status).toBe(200);
      const after = (await stateOf(cookieOf(ok), ip)) as Awaited<ReturnType<typeof stateOf>> & { freeTextCode: string | null };
      expect([after.needsHumanCheck, after.freeText, after.freeTextCode]).toEqual([false, true, null]);
    } finally {
      useEnv(PUBLIC_ENV);
      process.env.NEXT_PUBLIC_TURNSTILE_TEST = "0";
      resetConfig();
    }
  });
});

describe("a new visitor on the public demo", () => {
  it("needs the bot check before a board exists, and only once", async () => {
    const ip = freshIp();
    expect((await stateOf(undefined, ip)).needsHumanCheck).toBe(true);

    const none = await send({ presetId: "D01" }, { ip });
    expect(none.status).toBe(403);
    expect(((await none.json()) as { code: string }).code).toBe("turnstile");
    expect(cookieOf(none)).toBeUndefined();

    const ok = await send({ presetId: "D01", turnstile: TOKEN }, { ip });
    expect(ok.status).toBe(200);
    const cookie = cookieOf(ok)!;
    const s = await stateOf(cookie, ip);
    expect(s).toMatchObject({ needsHumanCheck: false, hasBoard: true, recordOnly: true });

    const again = await send({ presetId: "D04" }, { cookie, ip }); // no token: the board exists now
    expect(again.status).toBe(200);
  });

  it("Start over keeps the passed check: the new board needs no second check, so nothing waits for a token", async () => {
    const ip = freshIp();
    const cookie = cookieOf(await send({ presetId: "D01", turnstile: TOKEN }, { ip }))!;
    const r = await demoResetPost(new Request(`${BASE}/reset`, { method: "POST", body: "{}", headers: { "content-type": "application/json", "x-real-ip": ip, cookie: `${SANDBOX_COOKIE}=${cookie}` } }));
    expect(r.status).toBe(200);
    const fresh = cookieOf(r)!;
    expect(fresh).not.toBe(cookie);
    const after = await stateOf(fresh, ip);
    expect([after.hasBoard, after.needsHumanCheck, after.freeText]).toEqual([true, false, true]);
  });

  it("a board not marked as checked: a sample never waits on Cloudflare; a message of your own passes the check", async () => {
    const ip = freshIp();
    const cookie = cookieOf(await send({ presetId: "D01", turnstile: TOKEN }, { ip }))!;
    // as a board made before checks were kept per board (or by "Start over" before it kept the mark)
    await getDeps().redis.eval("return redis.call('DEL', KEYS[1])", [`${config().REDIS_PREFIX}:human:${cookie}`], []);
    expect((await stateOf(cookie, ip)).needsHumanCheck).toBe(true);
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const sample = await send({ presetId: "D04", turnstile: TOKEN }, { cookie, ip });
    expect(sample.status).toBe(200);
    expect(fetchSpy.mock.calls.filter(([u]) => String(u).includes("siteverify"))).toHaveLength(0); // no wait on Cloudflare
    const own = await send({ phone: "+1 555 0100 992", text: "We need a booking site for our gym.", turnstile: TOKEN }, { cookie, ip });
    expect(own.status).toBe(200);
    expect(fetchSpy.mock.calls.filter(([u]) => String(u).includes("siteverify"))).toHaveLength(1);
    expect((await stateOf(cookie, ip)).needsHumanCheck).toBe(false);
  });

  it("a hand-made cookie (well formed, never issued) is a new visitor, so it can't skip the check", async () => {
    const ip = freshIp();
    const forged = "ab".repeat(16);
    const r = await send({ presetId: "D01" }, { cookie: forged, ip });
    expect(r.status).toBe(403);
    expect(await db().sandbox.findUnique({ where: { id: forged } })).toBeNull();
  });

  it("is refused when Cloudflare says no", async () => {
    useEnv({ TURNSTILE_SECRET_KEY: FAIL });
    try {
      const r = await send({ presetId: "D01", turnstile: TOKEN }, { ip: freshIp() });
      expect(r.status).toBe(403);
    } finally { useEnv({ TURNSTILE_SECRET_KEY: PASS }); }
  });
});

describe("limits per network", () => {
  const own = (o: { cookie: string; ip: string }, text: string, id?: string) => send({ phone: "+1 555 0100 900", text, ...(id && { submissionId: id }) }, o);
  const leftFor = async (o: { cookie: string; ip: string }) => (await (await demoStateGet(new Request(`${BASE}/state`, { headers: { "x-real-ip": o.ip, cookie: `${SANDBOX_COOKIE}=${o.cookie}` } }))).json()) as { ownLeft: number; freeText: boolean; freeTextCode: string | null };

  it(`a visitor sends ${OWN_PER_VISITOR} leads of their own a day; samples still go, and Start over doesn't give more`, async () => {
    const ip = freshIp();
    const o = { ip, cookie: cookieOf(await send({ presetId: "D01", turnstile: TOKEN }, { ip }))! };
    expect((await leftFor(o)).ownLeft).toBe(OWN_PER_VISITOR); // a sample takes none
    expect((await send({ text: "No phone number." }, o)).status).toBe(400); // refused: takes none
    const last = crypto.randomUUID();
    for (let i = 1; i <= OWN_PER_VISITOR; i++) {
      expect((await own(o, `Hello number ${i}, we need a website.`, i === OWN_PER_VISITOR ? last : undefined)).status, `own lead ${i}`).toBe(200);
      expect((await leftFor(o)).ownLeft).toBe(OWN_PER_VISITOR - i);
    }
    const over = await own(o, "One more, please.");
    expect(over.status).toBe(429);
    expect(over.headers.get("retry-after")).toMatch(/^\d+$/);
    expect(((await over.json()) as { error: string }).error).toMatch(/your 3 own leads for today/);
    expect(await leftFor(o)).toMatchObject({ ownLeft: 0, freeText: false, freeTextCode: "used-up" });
    const again = await own(o, `Hello number ${OWN_PER_VISITOR}, we need a website.`, last); // "Deliver it again": the same lead
    expect((await again.json()) as object).toMatchObject({ ok: true, result: { status: "duplicate" } });
    expect((await send({ presetId: "D04" }, o)).status).toBe(200);

    const reset = await demoResetPost(new Request(`${BASE}/reset`, { method: "POST", body: "{}", headers: { "content-type": "application/json", "x-real-ip": ip, cookie: `${SANDBOX_COOKIE}=${o.cookie}` } }));
    const fresh = { ip, cookie: cookieOf(reset)! };
    expect(fresh.cookie).not.toBe(o.cookie);
    expect((await own(fresh, "After starting over.")).status).toBe(429);
  });

  it(`one network sends ${OWN_PER_NETWORK} own leads a day over all its boards, and two at once can't share the last one`, async () => {
    const redis = getDeps().redis;
    const net = networkKey(freshIp());
    for (let i = 0; i < OWN_PER_NETWORK - 1; i++) await reserveOwn(redis, `${net}-board-${i}`, net);
    const both = await Promise.allSettled([reserveOwn(redis, `${net}-x`, net), reserveOwn(redis, `${net}-y`, net)]);
    expect(both.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(await ownLeft(redis, `${net}-new`, net)).toMatchObject({ left: 0, why: expect.stringMatching(/Your network has used today's 10/) });
    await (both.find((r) => r.status === "fulfilled") as PromiseFulfilledResult<() => Promise<void>>).value(); // given back
    expect((await ownLeft(redis, `${net}-new`, net)).left).toBe(1);
    expect((await ownLeft(redis, `${net}-new`, net, new Date(Date.now() + 86_400_000))).left).toBe(OWN_PER_VISITOR); // a new day
  });

  it(`stops one network after ${LIMITS.network} actions an hour`, async () => {
    const ip = freshIp();
    const cookie = cookieOf(await send({ presetId: "D01", turnstile: TOKEN }, { ip }))!;
    const skip = () => demoSkipPost(new Request(`${BASE}/skip`, { method: "POST", body: "{}", headers: { "content-type": "application/json", "x-real-ip": ip, cookie: `${SANDBOX_COOKIE}=${cookie}` } }));
    for (let i = 1; i < LIMITS.network; i++) expect((await skip()).status, `action ${i + 1}`).toBe(200);
    expect((await skip()).status).toBe(429);
  });
});

describe("the daily model budget", () => {
  it("spendLlmCall refuses past the day's limit", async () => {
    useEnv({ DAILY_LLM_CALLS: "0" });
    try { await expect(spendLlmCall(getDeps().redis)).rejects.toBeInstanceOf(LimitedError); }
    finally { useEnv({ DAILY_LLM_CALLS: "300" }); }
  });

  it("once spent, free text is refused up front and the page turns it off; samples still work", async () => {
    const ip = freshIp();
    const cookie = cookieOf(await send({ presetId: "D01", turnstile: TOKEN }, { ip }))!;
    useEnv({ DAILY_LLM_CALLS: "0" });
    try {
      const r = await send({ phone: "+1 555 0100 901", text: "Need a booking system for my salon." }, { cookie, ip });
      expect(r.status).toBe(429);
      expect(((await r.json()) as { code: string }).code).toBe("budget");
      expect((await send({ presetId: "D04" }, { cookie, ip })).status).toBe(200);
    } finally { useEnv({ DAILY_LLM_CALLS: "300" }); }
  });

  it("every sample message and the reply text have a recorded answer, so they never use the budget", async () => {
    const { PRESETS, byId, REPLY_TEXT } = await import("../src/demo-presets");
    for (const p of PRESETS) expect(recordingFor(byId.get(p.id)!.message.body), p.id).not.toBeNull();
    expect(recordingFor(REPLY_TEXT)).not.toBeNull();
    // and each one carries how long the live model took, which the board shows as the Read time
    for (const p of PRESETS) expect(recordingFor(byId.get(p.id)!.message.body)!.liveMs, p.id).toBeGreaterThan(0);
  });
});

describe("OUTBOUND=record", () => {
  it("a hot lead runs the whole pipeline without a single outside request", async () => {
    const ip = freshIp();
    const r = await send({ presetId: "D01", turnstile: TOKEN }, { ip });
    const cookie = cookieOf(r)!;
    const { result } = (await r.json()) as { result: { messageId: string } };
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const run = await runLead(result.messageId);
    expect(run.outcome).toBe("processed");
    // With REDIS_CLIENT=rest the dedupe lock is itself a fetch to Redis: that one is ours, not an outside service.
    const redisRest = process.env.REDIS_CLIENT === "rest" ? process.env.UPSTASH_REDIS_REST_URL : undefined;
    const outside = fetchSpy.mock.calls.map(([u]) => String(u instanceof Request ? u.url : u)).filter((u) => !redisRest || !u.startsWith(redisRest));
    expect(outside).toEqual([]);

    const mirror = await db().crmMirror.findMany({ where: { sandboxId: cookie } });
    expect(mirror.map((m) => m.objectType).sort()).toEqual(["contact", "deal"]);
    const contact = await db().contact.findFirstOrThrow({ where: { sandboxId: cookie } });
    expect(contact.crmId).toMatch(/^mirror-/);
    const slack = await db().outbox.findMany({ where: { sandboxId: cookie, kind: "slack" } });
    expect(slack.every((o) => o.state === "sent" && o.providerId?.startsWith("recorded:"))).toBe(true);
    const f1 = await db().followup.findFirstOrThrow({ where: { contactId: contact.id, n: 1 } });
    expect(f1.state).toBe("scheduled"); // BullMQ in this test: the queued job sends it, nothing went out yet
    expect(f1.approval).toBe("pending"); // a demo board starts on Require approval
    expect(await sendFollowup(f1.id)).toMatchObject({ outcome: "awaiting-approval" });
    await db().followup.update({ where: { id: f1.id }, data: { approval: "approved" } });
    expect(await sendFollowup(f1.id)).toMatchObject({ outcome: "sent" });
    const fo = await db().outbox.findUniqueOrThrow({ where: { idempotencyKey: `followup:${f1.id}` } });
    expect(fo.providerId).toMatch(/^recorded:/);
  });
});

describe("recorded answers", () => {
  it("a reply replays one recording for every contact, but lands on each replying contact without another's details", async () => {
    const { RecordedLlm } = await import("../src/recorded");
    setDeps({ llm: new RecordedLlm({ extract: async () => { throw new Error("live model must not be called"); } }) });
    try {
      const ip = freshIp();
      const first = await send({ presetId: "D04", turnstile: TOKEN }, { ip }); // Demo user 2: email only
      const cookie = cookieOf(first)!;
      await runLead(((await first.json()) as { result: { messageId: string } }).result.messageId);
      const second = await send({ presetId: "D01" }, { cookie, ip }); // Demo user 1: WhatsApp, phone only
      await runLead(((await second.json()) as { result: { messageId: string } }).result.messageId);
      const contacts = await db().contact.findMany({ where: { sandboxId: cookie } });
      expect(contacts).toHaveLength(2);
      for (const c of contacts) {
        const r = await demoReplyPost(new Request(`${BASE}/reply`, { method: "POST", body: JSON.stringify({ contactId: c.id }), headers: { "content-type": "application/json", "x-real-ip": ip, cookie: `${SANDBOX_COOKIE}=${cookie}` } }));
        const { result } = (await r.json()) as { result: { messageId: string } };
        await expect(runLead(result.messageId)).resolves.toMatchObject({ outcome: "processed" });
      }
      const after = await db().contact.findMany({ where: { sandboxId: cookie }, include: { leads: true } });
      expect(after).toHaveLength(2);
      for (const c of after) {
        const before = contacts.find((x) => x.id === c.id)!;
        expect({ phone: c.phoneE164, email: c.emailNorm }).toEqual({ phone: before.phoneE164, email: before.emailNorm });
        expect(c.leads).toHaveLength(2);
        expect(c.repliedAt).not.toBeNull();
      }
    } finally { setDeps({ llm: testLlm }); }
  });

  it("a recording keeps only identity details that are in the message text", async () => {
    const { ownIdentityOnly } = await import("../src/recorded");
    const x = { ...answers.values().next().value!, name: "Demo user 1", email: "demo1@x.example", phone: "+1 555 0100 101", company: "Demo Clinic" };
    expect(ownIdentityOnly(x, "Thanks, let's talk.")).toMatchObject({ name: null, email: null, phone: null, company: null });
    expect(ownIdentityOnly(x, "I'm Demo user 1 of Demo Clinic, demo1@x.example, call 15550100101")).toMatchObject({ name: "Demo user 1", email: "demo1@x.example", phone: "+1 555 0100 101", company: "Demo Clinic" });
  });
});

describe("demo boards on QStash", () => {
  it("send the day-0 follow-up at once and queue no delayed jobs", async () => {
    await closeQueue();
    useEnv({ QUEUE_BACKEND: "qstash", QSTASH_URL: "http://127.0.0.1:9", QSTASH_TOKEN: "test-token", QSTASH_CURRENT_SIGNING_KEY: "sig_test_current", QSTASH_NEXT_SIGNING_KEY: "sig_test_next", CRM_SYNC: "inline" });
    try {
      const t = await defaultTenant();
      const sandboxId = "cd".repeat(16);
      made.push(sandboxId);
      // Auto-send: this checks what the queue does with a due follow-up, not approval.
      await db().sandbox.upsert({ where: { id: sandboxId }, create: { id: sandboxId, tenantId: t.id, sendMode: "auto" }, update: { sendMode: "auto" } });
      const queued: unknown[] = [];
      const f = (fixtures.leads as { id: string; message: { from: { name?: string; email?: string; phone?: string }; body: string } }[]).find((x) => x.id === "D04")!;
      const [res] = await intake([parseForm({ formId: `form-q-${crypto.randomUUID()}`, ...f.message.from, message: f.message.body })], { tenantId: t.id, sandboxId }, { enqueue: async (...a) => { queued.push(a); } });
      queued.length = 0;
      // QSTASH_URL points at a closed port: any job the pipeline tried to queue would make runLead throw.
      await expect(runLead(res!.messageId!)).resolves.toMatchObject({ outcome: "processed" });
      const fs = await db().followup.findMany({ where: { sandboxId }, orderBy: { n: "asc" } });
      expect(fs.map((x) => x.state)).toEqual(["sent", "scheduled", "scheduled"]);
    } finally {
      await closeQueue();
      useEnv({ QUEUE_BACKEND: "bullmq" });
      delete process.env.CRM_SYNC; resetConfig();
    }
  });
});

describe("the follow-up allowlist", () => {
  const sent: string[] = [];
  const real: FollowupSender = { send: async (m) => { sent.push(m.followupId); return { id: "real-1" }; } };
  const msg = (to: string, channel = "whatsapp") => ({ followupId: "f1", n: 1, channel, to: channel === "whatsapp" ? { phone: to, email: null } : { email: to, phone: null }, text: "hi" });

  it("lets only listed recipients through, whatever the spelling, and refuses before any request", async () => {
    const s = allowlisted(real, "+1 555-0100-777, Owner@Lead-Router.example");
    await expect(s.send(msg("+15550100777"))).resolves.toEqual({ id: "real-1" });
    await expect(s.send(msg("owner@lead-router.example", "email"))).resolves.toEqual({ id: "real-1" });
    await expect(s.send(msg("+15550100999"))).rejects.toBeInstanceOf(NotAllowed);
    await expect(allowlisted(real, "").send(msg("+15550100777"))).rejects.toBeInstanceOf(NotAllowed);
    expect(sent).toEqual(["f1", "f1"]);
  });

  it("with FOLLOWUP_MODE=real a follow-up to someone else is stopped, not sent", async () => {
    useEnv({ OUTBOUND: "services", DEPLOY_ENV: "", FOLLOWUP_MODE: "real", FOLLOWUP_REAL_ALLOWLIST: "+15550100777" });
    const spy = vi.fn(async () => ({ id: "should-not" }));
    setDeps({ llm: testLlm, sender: { send: spy } });
    try {
      const t = await defaultTenant();
      const sandboxId = "ef".repeat(16);
      made.push(sandboxId);
      const c = await db().contact.create({ data: { tenantId: t.id, sandboxId, key: `k-${crypto.randomUUID()}`, phoneE164: "+15550100123", lastInboundAt: new Date() } });
      const f = await db().followup.create({ data: { tenantId: t.id, sandboxId, contactId: c.id, n: 1, dueAt: new Date(), text: "hi", channel: "whatsapp", recipient: "+15550100123" } });
      expect(await sendFollowup(f.id)).toMatchObject({ outcome: "not-allowed" });
      expect(spy).not.toHaveBeenCalled();
      expect((await db().followup.findUniqueOrThrow({ where: { id: f.id } })).stoppedReason).toMatch(/ALLOWLIST/);
    } finally {
      useEnv(PUBLIC_ENV);
      useEnv({ FOLLOWUP_MODE: "mock", FOLLOWUP_REAL_ALLOWLIST: "" });
      setDeps({ llm: testLlm });
    }
  });
});

describe("other public-deploy rules", () => {
  it("the form intake needs the intake token", async () => {
    const body = JSON.stringify({ formId: `form-${crypto.randomUUID()}`, email: "x@example.com", message: "hello" });
    const r = await formPost(new Request("http://x/api/intake/form", { method: "POST", body, headers: { "content-type": "application/json" } }));
    expect(r.status).toBe(401);
  });

  it("the nightly cleanup needs the cron secret and removes boards idle for a day, CRM copy included", async () => {
    expect((await cleanupGet(new Request("http://x/api/cron/cleanup"))).status).toBe(401);
    const t = await defaultTenant();
    const old = "0f".repeat(16);
    await db().sandbox.upsert({ where: { id: old }, create: { id: old, tenantId: t.id, lastSeenAt: new Date(Date.now() - 2 * 86_400_000) }, update: { lastSeenAt: new Date(Date.now() - 2 * 86_400_000) } });
    await db().crmMirror.create({ data: { tenantId: t.id, sandboxId: old, objectType: "contact", key: "k-old", properties: {} } });
    const ok = await cleanupGet(new Request("http://x/api/cron/cleanup", { headers: { authorization: `Bearer ${PUBLIC_ENV.CRON_SECRET}` } }));
    expect(ok.status).toBe(200);
    expect(await db().sandbox.findUnique({ where: { id: old } })).toBeNull();
    expect(await db().crmMirror.count({ where: { sandboxId: old } })).toBe(0);
    expect(await cleanupSandboxes()).toBeGreaterThanOrEqual(0);
  });
});
