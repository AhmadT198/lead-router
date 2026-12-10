// Milestone 3 checks, against the real local Postgres and Redis (pnpm infra:up).
//   - a bad WhatsApp signature is refused and stores nothing
//   - the same message twice is one row and one job
//   - a worker picks the job up; a job that keeps failing ends in the dead-letter table
import { afterAll, describe, expect, it } from "vitest";
import { signWhatsapp, toWire } from "@lr/core";
import { BullMqQueue, startWorker } from "@lr/adapters";
import { closeDb, db } from "@lr/db";
import { closeQueue, config, deadLetter, defaultTenant, emailPost, formPost, processLead, queue, replayDeadLetters, sweepStuck, whatsappGet, whatsappPost } from "../src";

const sandbox = `t-${Date.now().toString(36)}`;
const post = (channel: string, body: string, headers: Record<string, string> = {}) =>
  new Request(`http://local/api/intake/${channel}`, { method: "POST", headers: { "content-type": "application/json", "x-lr-sandbox": sandbox, ...headers }, body });
const wa = (externalId: string, text = "Hi, we need a booking site, budget $3k") =>
  JSON.stringify(toWire({ channel: "whatsapp", externalId, from: { name: "Test Person", phone: "15550109001" }, body: text }));
type Body = { ok: boolean; results: { status: string; messageId: string | null }[] };
const read = async (r: Response | Promise<Response>) => (await (await r).json()) as Body;
const rows = (externalId: string) => db().inboundMessage.count({ where: { sandboxId: sandbox, externalId } });
const until = async (ok: () => Promise<boolean>, ms = 15_000) => {
  const end = Date.now() + ms;
  while (!(await ok())) { if (Date.now() > end) throw new Error("timed out"); await new Promise((r) => setTimeout(r, 100)); }
};

afterAll(async () => {
  await db().contact.deleteMany({ where: { sandboxId: sandbox } }); // the worker test runs the pipeline: a contact and its follow-ups
  await db().inboundMessage.deleteMany({ where: { sandboxId: sandbox } });
  await db().outbox.deleteMany({ where: { sandboxId: sandbox } });
  await closeQueue();
  await closeDb();
});

describe("WhatsApp intake", () => {
  it("answers Meta's subscription check only with the right verify token", async () => {
    const ok = await whatsappGet(new Request(`http://local/x?hub.mode=subscribe&hub.verify_token=${config().WHATSAPP_VERIFY_TOKEN}&hub.challenge=12345`));
    expect([ok.status, await ok.text()]).toEqual([200, "12345"]);
    expect((await whatsappGet(new Request("http://local/x?hub.mode=subscribe&hub.verify_token=wrong-token&hub.challenge=1"))).status).toBe(403);
  });

  it("refuses a bad or missing signature and stores nothing", async () => {
    const body = wa("wamid.bad");
    expect((await whatsappPost(post("whatsapp", body, { "x-hub-signature-256": signWhatsapp(body, "some-other-secret-123") }))).status).toBe(401);
    expect((await whatsappPost(post("whatsapp", body))).status).toBe(401);
    // the signature covers the exact bytes: the same JSON re-serialized differently fails
    const reordered = JSON.stringify(JSON.parse(body), null, 1);
    expect((await whatsappPost(post("whatsapp", reordered, { "x-hub-signature-256": signWhatsapp(body, config().WHATSAPP_APP_SECRET) }))).status).toBe(401);
    expect(await rows("wamid.bad")).toBe(0);
  });

  it("stores the same message once and queues it once, however often it arrives", async () => {
    const body = wa("wamid.twice");
    const sig = { "x-hub-signature-256": signWhatsapp(body, config().WHATSAPP_APP_SECRET) };
    const first = await read(whatsappPost(post("whatsapp", body, sig)));
    const again = await Promise.all([1, 2, 3].map(async () => read(whatsappPost(post("whatsapp", body, sig)))));
    expect(first.results[0]!.status).toBe("queued");
    expect(again.map((r) => r.results[0]!.status)).toEqual(["duplicate", "duplicate", "duplicate"]);
    expect(await rows("wamid.twice")).toBe(1);

    const id = first.results[0]!.messageId as string;
    const q = (queue() as BullMqQueue).queue("process-lead");
    expect(await q.getJob(id)).toBeDefined();
    // even if something enqueues it again (a retry, the sweeper), there is still one job
    await queue().enqueue("process-lead", { messageId: id }, { dedupeId: id });
    const jobs = (await q.getJobs(["waiting", "active", "completed", "delayed", "failed"])).filter((j) => j.id === id);
    expect(jobs).toHaveLength(1);
  });

  it("acknowledges status callbacks without storing anything", async () => {
    const body = JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "0", changes: [{ field: "messages", value: { messaging_product: "whatsapp", metadata: { display_phone_number: "1", phone_number_id: "0" }, statuses: [{}] } }] }] });
    const r = await whatsappPost(post("whatsapp", body, { "x-hub-signature-256": signWhatsapp(body, config().WHATSAPP_APP_SECRET) }));
    expect(r.status).toBe(200);
    expect((await read(r)).results).toEqual([]);
  });
});

describe("form and email intake", () => {
  it("dedupes a double-submitted form by its form id", async () => {
    const body = JSON.stringify({ formId: "form-dbl-0001", name: "Test", email: "t@example.com", message: "Need a site" });
    const a = await read(formPost(post("form", body)));
    const b = await read(formPost(post("form", body)));
    expect([a.results[0]!.status, b.results[0]!.status]).toEqual(["queued", "duplicate"]);
  });
  it("rejects invalid forms and quietly drops honeypot submissions", async () => {
    expect((await formPost(post("form", JSON.stringify({ formId: "short", message: "" })))).status).toBe(400);
    const bot = await formPost(post("form", JSON.stringify({ formId: "form-bot-0001", message: "buy now", website: "http://spam.example" })));
    expect(bot.status).toBe(200);
    expect(await rows("form-bot-0001")).toBe(0);
  });
  it("requires the intake token for email when one is set", async () => {
    const body = JSON.stringify({ id: "gmail-t-1", from: { email: "a@example.com" }, text: "hello" });
    expect((await emailPost(post("email", body))).status).toBe(config().INTAKE_TOKEN ? 401 : 200);
    if (config().INTAKE_TOKEN) {
      expect((await emailPost(post("email", body, { authorization: `Bearer ${config().INTAKE_TOKEN}` }))).status).toBe(200);
      expect(await rows("gmail-t-1")).toBe(1);
    }
  });
});

describe("workers", () => {
  it("a worker picks up a queued message and processes it once", async () => {
    const c = config();
    const w = startWorker("process-lead", async (p) => processLead(String(p.messageId)), { redisUrl: c.REDIS_URL, prefix: c.REDIS_PREFIX, attempts: 3, concurrency: 5, onFinalFailure: deadLetter });
    try {
      const r = await read(formPost(post("form", JSON.stringify({ formId: "form-worker-0001", email: "w@example.com", message: "Need a booking system" }))));
      const id = r.results[0]!.messageId as string;
      await until(async () => (await db().inboundMessage.findUnique({ where: { id } }))?.status === "done");
      expect(await processLead(id)).toEqual({ messageId: id, outcome: "already-done" });
    } finally {
      await w.close();
    }
  });

  it("a job that fails every attempt lands in the dead-letter table", async () => {
    const c = config();
    const prefix = `lrtest-${sandbox}`; // its own queues, so no real job is touched
    const q = new BullMqQueue({ redisUrl: c.REDIS_URL, prefix, attempts: 2 });
    const dedupeId = `dlq-${sandbox}`;
    let calls = 0;
    let down = true;
    const w = startWorker("process-lead", async () => { calls++; if (down) throw new Error("HubSpot down (test)"); }, { redisUrl: c.REDIS_URL, prefix, attempts: 2, concurrency: 1, onFinalFailure: deadLetter });
    try {
      await q.enqueue("process-lead", { messageId: "00000000-0000-4000-8000-000000000000" }, { dedupeId });
      await until(async () => (await db().deadLetter.count({ where: { dedupeId } })) === 1, 20_000);
      const d = await db().deadLetter.findFirstOrThrow({ where: { dedupeId } });
      expect({ calls, attempts: d.attempts, error: d.error }).toEqual({ calls: 2, attempts: 2, error: "HubSpot down (test)" });

      // HubSpot is back: Replay runs the job again under the same id (BullMQ still holds the failed one), once.
      down = false;
      expect(await replayDeadLetters({ id: d.id }, q)).toEqual([d.id]);
      await until(async () => calls === 3, 10_000);
      expect(await replayDeadLetters({ id: d.id }, q)).toEqual([]); // already replayed: not sent twice
      await new Promise((r) => setTimeout(r, 500));
      expect(calls).toBe(3);
    } finally {
      await w.close();
      await q.queue("process-lead").obliterate({ force: true });
      await q.close();
      await db().deadLetter.deleteMany({ where: { dedupeId } });
    }
  });
});

describe("sweeper", () => {
  it("re-queues a message that was stored but never queued, once", async () => {
    const t = await defaultTenant();
    const old = new Date(Date.now() - 5 * 60_000);
    const m = await db().inboundMessage.create({ data: { tenantId: t.id, sandboxId: sandbox, channel: "form", externalId: "form-orphan-0001", body: "Need a site", receivedAt: old, createdAt: old } });
    const q = (queue() as BullMqQueue).queue("process-lead");
    expect(await q.getJob(m.id)).toBeUndefined();
    expect(await sweepStuck(queue())).toBeGreaterThanOrEqual(1);
    await sweepStuck(queue()); // a second sweep (or another worker sweeping) adds nothing
    const jobs = (await q.getJobs(["waiting", "active", "completed", "delayed", "failed"])).filter((j) => j.id === m.id);
    expect(jobs).toHaveLength(1);
  });
  it("leaves fresh messages alone (their job is on its way)", async () => {
    const t = await defaultTenant();
    const m = await db().inboundMessage.create({ data: { tenantId: t.id, sandboxId: sandbox, channel: "form", externalId: "form-fresh-0001", body: "x", receivedAt: new Date() } });
    await sweepStuck(queue());
    expect(await (queue() as BullMqQueue).queue("process-lead").getJob(m.id)).toBeUndefined();
  });
});
