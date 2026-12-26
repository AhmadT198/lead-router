// Slack alerts and sheet rows sent by the worker loops (SLACK_SHEET_SYNC=batch), against the local Postgres, Redis and
// the mock services. The faults store the post or the rows and then answer 500: the case where repeating makes a copy.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { InboundMessage, LeadExtraction } from "@lr/core";
import { SlackNotifier } from "@lr/adapters";
import { closeDb, db } from "@lr/db";
import { appendSheetRows, closeDeps, closeQueue, config, defaultTenant, getDeps, resetConfig, runLead, sendNextAlert, sendOnce, setDeps, startSendLoops } from "../src";

process.env.SLACK_SHEET_SYNC = "batch";
process.env.SLACK_MS_PER_ALERT = "100";
process.env.SHEET_MS_PER_APPEND = "50";
resetConfig();

const sandbox = `sl-${Date.now().toString(36)}`;
const MOCKS = config().MOCK_BASE_URL;
let tenantId = "", n = 0;
const x = (o: Partial<LeadExtraction>): LeadExtraction => ({
  name: null, company: null, email: null, phone: null, need: "A website", budget: null, timeline: null, urgency: "medium", language: "en", score: 90, reason: "test", suggestedReply: "Thanks.", isSpam: false, ...o,
});
const answers = new Map<string, LeadExtraction>();
const post = (path: string, body: object) => fetch(`${MOCKS}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
type Stats = { slack: { messages: { metadata?: { event_payload?: { leadId?: string } } }[] }; sheets: Record<string, unknown[][]> };
const stats = async () => (await (await fetch(`${MOCKS}/_stats`)).json()) as Stats;
const alerts = async (lid: string) => (await stats()).slack.messages.filter((m) => m.metadata?.event_payload?.leadId === lid).length;
const rows = async (lid: string) => ((await stats()).sheets[`${config().SHEET_ID}!Leads`] ?? []).filter((r) => r[0] === lid).length;

/** One message through the pipeline; its alert and row are then waiting in the outbox. */
async function lead(score = 90) {
  const i = ++n, body = `send-loops ${sandbox} ${i}`;
  answers.set(body, x({ score }));
  const m = await db().inboundMessage.create({ data: { tenantId, sandboxId: sandbox, channel: "email", externalId: `${sandbox}-${i}`, fromName: `Person ${i}`, fromEmail: `p${i}@${sandbox}-${i}.example`, body, receivedAt: new Date() } });
  const r = await runLead(m.id);
  return { id: r.leadId!, lid: `email:${m.externalId}` };
}
const box = (key: string) => db().outbox.findUnique({ where: { idempotencyKey: key } });
/** Runs a sender until this run has nothing waiting, going past the errors the faults cause. */
async function drain(send: () => Promise<number>, kind: "slack" | "sheet") {
  const errors: string[] = [];
  for (let i = 0; i < 60; i++) {
    if (!(await db().outbox.count({ where: { sandboxId: sandbox, kind, state: { in: ["queued", "sending"] } } }))) return errors;
    try { await send(); } catch (e) { errors.push((e as Error).message); }
  }
  throw new Error(`still waiting after 60 tries: ${errors.join("; ")}`);
}

beforeAll(async () => {
  tenantId = (await defaultTenant()).id;
  setDeps({ llm: { async extract(m: InboundMessage) { return { value: answers.get(m.body)!, model: "test:fixed" }; } } });
});
afterAll(async () => {
  await post("/_faults", { slackLost: 0, sheetLost: 0 });
  await db().contact.deleteMany({ where: { sandboxId: sandbox } });
  await db().inboundMessage.deleteMany({ where: { sandboxId: sandbox } });
  await db().outbox.deleteMany({ where: { sandboxId: sandbox } });
  await closeDeps(); await closeQueue(); await closeDb();
});

describe("Slack and Sheets worker loops", () => {
  it("the job only queues; the loops send one alert per hot lead and one row per lead", async () => {
    const hot = await lead(90), cold = await lead(10);
    expect((await box(`slack:${hot.id}`))?.state).toBe("queued");
    expect(await box(`slack:${cold.id}`)).toBeNull();
    expect(await rows(hot.lid)).toBe(0);
    expect(await drain(sendNextAlert, "slack")).toEqual([]);
    expect(await drain(appendSheetRows, "sheet")).toEqual([]);
    expect([await alerts(hot.lid), await alerts(cold.lid), await rows(hot.lid), await rows(cold.lid)]).toEqual([1, 0, 1, 1]);
    expect((await box(`slack:${hot.id}`))?.providerId).toMatch(/^\d+\.\d+$/);
  });

  it("a post Slack stored but answered 500 for is found there, not posted again", async () => {
    const a = await lead();
    await post("/_faults", { slackLost: 1 });
    expect(await drain(sendNextAlert, "slack")).toEqual(["Slack answered 500"]);
    expect(await alerts(a.lid)).toBe(1);
    expect((await box(`slack:${a.id}`))?.state).toBe("sent");
  });

  it("rows the sheet stored but answered 500 for are not appended again; newer rows still are", async () => {
    const a = await lead(10), b = await lead(10);
    await post("/_faults", { sheetLost: 1 });
    await expect(appendSheetRows()).rejects.toThrow(/Sheets answered 500/);
    const c = await lead(10);
    await drain(appendSheetRows, "sheet");
    expect([await rows(a.lid), await rows(b.lid), await rows(c.lid)]).toEqual([1, 1, 1]);
  });

  it("posted, but writing it down failed: the next attempt looks first", async () => {
    const a = await lead();
    const real = getDeps().notifier;
    let once = true;
    setDeps({ llm: getDeps().llm, notifier: {
      alreadyPosted: (l, s) => real.alreadyPosted!(l, s),
      hotLead: async (al) => { const r = await real.hotLead(al); if (once) { once = false; return { get id(): string { return r.id; }, ...{ id: { toString() { throw new Error("db"); } } as never } }; } return r; },
    } });
    const errors = await drain(sendNextAlert, "slack");
    expect(errors).toHaveLength(1);
    expect(await alerts(a.lid)).toBe(1);
    setDeps({ llm: getDeps().llm });
  });

  it("two workers at once: nothing twice, and alerts keep their pace", async () => {
    const all = await Promise.all(Array.from({ length: 6 }, () => lead()));
    const t0 = Date.now();
    const w = [startSendLoops({ idleMs: 20 }), startSendLoops({ idleMs: 20 })];
    while (await db().outbox.count({ where: { sandboxId: sandbox, state: { in: ["queued", "sending"] }, kind: { in: ["slack", "sheet"] } } })) await new Promise((r) => setTimeout(r, 20));
    const ms = Date.now() - t0;
    await Promise.all(w.map((l) => l.stop()));
    for (const a of all) expect([await alerts(a.lid), await rows(a.lid)]).toEqual([1, 1]);
    expect(ms).toBeGreaterThanOrEqual(450); // six alerts, 100 ms apart
  });

  it("finds an alert more than 200 messages back when it knows when the lead arrived", async () => {
    const slack = new SlackNotifier({ baseUrl: config().SLACK_BASE_URL, token: "mock", channel: "#x", channelId: "C0MOCKDEMO" });
    const alert = (leadId: string) => slack.hotLead({ leadId, contactKey: "k", name: null, company: null, need: "x", budget: null, score: 90, channel: "email" });
    const since = new Date(), id = `${sandbox}-deep`;
    const { id: ts } = await alert(id);
    for (let i = 0; i < 9; i++) await Promise.all(Array.from({ length: 50 }, (_, j) => alert(`${id}-${i}-${j}`)));
    expect(await slack.alreadyPosted(id)).toBeNull(); // the latest 200 only: why the arrival time is passed
    expect(await slack.alreadyPosted(id, since)).toBe(ts);
    expect(await slack.alreadyPosted(`${id}-never`, since)).toBeNull();
  });

  it("inline mode too: an unclear answer is looked up before the retry sends", async () => {
    const { notifier } = getDeps(), lid = `${sandbox}-inline`, key = `slack:${lid}`;
    const o = { kind: "slack" as const, tenantId, sandboxId: sandbox, payload: {} };
    const send = async () => (await notifier.hotLead({ leadId: lid, contactKey: "k", name: null, company: null, need: "x", budget: null, score: 90, channel: "email" })).id;
    await post("/_faults", { slackLost: 1 });
    await expect(sendOnce(key, o, send, () => notifier.alreadyPosted!(lid, new Date()))).rejects.toThrow(/500/);
    expect(await sendOnce(key, o, send, () => notifier.alreadyPosted!(lid, new Date()))).toBe("reconciled");
    expect(await alerts(lid)).toBe(1);
  });
});
