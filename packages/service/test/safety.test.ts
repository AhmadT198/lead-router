// The safety net end to end: the pipeline with an AI that is wrong, against the local stack and the mock services.
//   - it calls a real customer spam: they still get a contact, an alert and follow-ups that wait for a person
//   - it invents another customer's email: the two are not merged
//   - it never answers: the lead still goes through (jobs-http.test.ts), and here through BullMQ's final failure
//   - real spam is filtered, and "Not spam" brings it back once, only on its own board
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { InboundMessage, LeadExtraction } from "@lr/core";
import { closeDb, db } from "@lr/db";
import { advanceClock, approveAllWaiting, closeDeps, closeQueue, config, deadLetter, defaultTenant, offsetMs, releaseSpam, runLead, setDeps, sweepStuck } from "../src";

const sandbox = `t-${Date.now().toString(36)}-net`, other = `${sandbox}-other`;
const SPAM = "Get 10,000 real followers for only $9!!! Limited offer, click bit.ly/fake-promo";
const x = (o: Partial<LeadExtraction> = {}): LeadExtraction => ({
  name: null, company: null, email: null, phone: null, need: "A new logo", budget: null, timeline: null, urgency: "medium", language: "en",
  score: 5, reason: "test", suggestedReply: "", isSpam: false, ...o,
});
let answer: LeadExtraction | Error = x();
let tenantId = "", n = 0;
async function message(body: string, from: { name?: string; email?: string }, sb = sandbox) {
  return db().inboundMessage.create({ data: { tenantId, sandboxId: sb, channel: "form", externalId: `${sb}-${++n}`, body, fromName: from.name, fromEmail: from.email, receivedAt: new Date() } });
}
const leadOf = (messageId: string) => db().lead.findUniqueOrThrow({ where: { messageId }, include: { steps: true, message: true, contact: { include: { followups: { orderBy: { n: "asc" } } } } } });
const kinds = (l: { extracted: unknown }) => (l.extracted as { review: { kind: string }[] }).review.map((r) => r.kind);
const slackFor = async (externalId: string) => {
  const s = (await (await fetch(`${config().MOCK_BASE_URL}/_stats`)).json()) as { slack: { messages: { text: string; metadata?: { event_payload?: { leadId?: string } } }[] } };
  return s.slack.messages.filter((m) => m.metadata?.event_payload?.leadId === `form:${externalId}`).map((m) => m.text);
};

beforeAll(async () => {
  tenantId = (await defaultTenant()).id;
  setDeps({ llm: { async extract(_: InboundMessage) { if (answer instanceof Error) throw answer; return { value: answer, model: "test:wrong" }; } } });
});
afterAll(async () => {
  for (const sandboxId of [sandbox, other]) {
    await db().contact.deleteMany({ where: { sandboxId } });
    await db().inboundMessage.deleteMany({ where: { sandboxId } });
    await db().outbox.deleteMany({ where: { sandboxId } });
    await db().sandbox.deleteMany({ where: { id: sandboxId } });
  }
  await closeDeps();
  await closeQueue();
  await closeDb();
});

describe("the AI calls a real customer spam", () => {
  it("they are kept, a person is told, and nothing is sent to them on its own, even on Auto-send", async () => {
    answer = x({ isSpam: true, suggestedReply: "No thank you." });
    const m = await message("Hello, looking for a new logo and brand kit.", { name: "Gio", email: `gio@${sandbox}.example` });
    await runLead(m.id);
    const l = await leadOf(m.id);
    expect(l.tier).toBe("cold");
    expect(kinds(l)).toEqual(["not-spam"]);
    expect(l.contact).not.toBeNull();
    expect(l.contact!.followups.map((f) => f.approval)).toEqual(["pending", "pending", "pending"]);
    expect(l.contact!.followups[0]!.text).not.toMatch(/No thank you/); // written believing it was spam
    const alerts = await slackFor(m.externalId);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatch(/^Check this lead: Gio/);
    await approveAllWaiting(sandbox, new Date(Date.now() + 1e10)); // what switching the board to Auto-send does
    expect((await leadOf(m.id)).contact!.followups.map((f) => [f.state, f.approval])).toEqual(Array(3).fill(["scheduled", "pending"]));
  });
});

it("an email the AI invented doesn't merge two customers", async () => {
  answer = x();
  const a = await message("I need a website", { name: "Ada Stone", email: `ada@${sandbox}.example` });
  await runLead(a.id);
  answer = x({ email: `ada@${sandbox}.example` });
  const b = await db().inboundMessage.create({ data: { tenantId, sandboxId: sandbox, channel: "whatsapp", externalId: `${sandbox}-w`, body: "I need an app", fromName: "Bo Reyes", fromPhone: "15550100777", receivedAt: new Date() } });
  await runLead(b.id);
  const [la, lb] = [await leadOf(a.id), await leadOf(b.id)];
  expect(lb.contactId).not.toBe(la.contactId);
  expect(lb.contact!.emailNorm).toBeNull();
  expect(kinds(lb)).toEqual(["contact"]);
});

it("the AI never answers: after the last attempt the lead goes on, unread", async () => {
  answer = new Error("every model down (test)");
  const m = await message("Do you do wedding sites?", { name: "Cy", email: `cy@${sandbox}.example` });
  await expect(runLead(m.id)).rejects.toThrow(/every model down/);
  expect(await deadLetter({ name: "process-lead", id: m.id, data: { messageId: m.id }, attemptsMade: 5 }, answer)).toBe("continued");
  const l = await leadOf(m.id);
  expect(l.message.status).toBe("done");
  expect(kinds(l)).toEqual(["unread"]);
  expect((await slackFor(m.externalId))[0]).toMatch(/^Check this lead: Cy.*wedding sites/);
  expect(await db().deadLetter.count({ where: { dedupeId: m.id } })).toBe(0);
});

describe("real spam, then Not spam", () => {
  it("is filtered; released once, by its own board only; follow-ups start from the release", async () => {
    answer = x({ isSpam: true, score: 0, followups: ["No thank you.", "", ""] });
    const m = await message(SPAM, { name: "Promo", email: `promo@${sandbox}.example` });
    await runLead(m.id);
    const l = await leadOf(m.id);
    expect(l.tier).toBe("spam");
    expect(l.contact).toBeNull();
    expect(await releaseSpam(other, l.id)).toBeNull();
    expect(await releaseSpam("", l.id)).toBeNull();

    await advanceClock(tenantId, sandbox, 5 * config().FOLLOWUP_UNIT_SECONDS * 1000);
    const both = await Promise.all([releaseSpam(sandbox, l.id), releaseSpam(sandbox, l.id)]);
    expect(both.filter(Boolean)).toHaveLength(1);
    expect((await db().inboundMessage.findUniqueOrThrow({ where: { id: m.id } })).status).toMatch(/queued|processing|done/);
    await runLead(m.id);
    const after = await leadOf(m.id);
    expect(after.message.status).toBe("done");
    expect(kinds(after)).toEqual(["released"]);
    expect(after.contact!.followups.map((f) => f.approval)).toEqual(["pending", "pending", "pending"]);
    expect(after.contact!.followups[0]!.text).not.toMatch(/No thank you/);
    const now = Date.now() + (await offsetMs(sandbox));
    expect(after.contact!.followups.filter((f) => f.dueAt.getTime() <= now).map((f) => f.n)).toEqual([1]); // not all three at once
    expect(await db().outbox.count({ where: { idempotencyKey: `sheet:${l.id}` } })).toBe(1); // still one row
    expect(await slackFor(m.externalId)).toEqual([]); // the person who released it already knows
  });

  it("a release whose queue message was lost is picked up by the sweeper", async () => {
    answer = x({ isSpam: true, score: 0 });
    const m = await message(SPAM, { name: "Promo 2", email: `promo2@${sandbox}.example` });
    await runLead(m.id);
    await db().inboundMessage.update({ where: { id: m.id }, data: { status: "queued", createdAt: new Date(Date.now() - 120_000) } });
    const sent: string[] = [];
    await sweepStuck({ async enqueue(_: string, p: object) { sent.push((p as { messageId: string }).messageId); } });
    expect(sent).toContain(m.id);
    await db().inboundMessage.update({ where: { id: m.id }, data: { status: "done" } });
  });
});
