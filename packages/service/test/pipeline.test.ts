// Milestone 4 checks: the pipeline against the real local Postgres and Redis and the mock services (pnpm mocks).
// The model is replaced by a fixed answer per message body; HubSpot, Slack, Sheets and follow-ups are the mocks.
//   - two messages from one person at the same moment make one contact (exact key and fuzzy)
//   - a reply stops the follow-ups
//   - HubSpot 429s are waited out: the lead still syncs, once
//   - a crash between "sending" and "sent": Slack is reconciled, not re-sent; a follow-up is not re-sent at all
//   - a retried job skips the steps already done (the model is asked once)
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Channel, InboundMessage, LeadExtraction } from "@lr/core";
import { closeDb, db } from "@lr/db";
import { closeDeps, closeQueue, config, dealFor, defaultTenant, runLead, sendFollowup, sendOnce, setDeps, syncCrmBatch } from "../src";

const sandbox = `t-${Date.now().toString(36)}`;
const MOCKS = config().MOCK_BASE_URL;
let tenantId = "";
let n = 0;

const x = (o: Partial<LeadExtraction> = {}): LeadExtraction => ({
  name: null, company: null, email: null, phone: null, need: "A booking website for our studio", budget: { amount: 3000, currency: "USD" },
  timeline: "next month", urgency: "medium", language: "en", score: 60, reason: "test", suggestedReply: "Thanks, we'll be in touch.", isSpam: false, ...o,
});
const answers = new Map<string, LeadExtraction>();
const llm = { calls: 0, async extract(m: InboundMessage) { llm.calls++; return { value: answers.get(m.body) ?? x(), model: "test:fixed" }; } };

async function message(channel: Channel, from: { name?: string; email?: string; phone?: string }, extraction: LeadExtraction, receivedAt = new Date()) {
  // The readings here are made up, so the message states their facts: otherwise the safety net would mark them.
  const facts = [extraction.company, extraction.email, extraction.phone, extraction.name, extraction.budget && `budget ${extraction.budget.amount} ${extraction.budget.currency}`].filter(Boolean).join(", ");
  const body = `test message ${sandbox} #${++n} ${facts}`;
  answers.set(body, extraction);
  const m = await db().inboundMessage.create({
    data: { tenantId, sandboxId: sandbox, channel, externalId: `${sandbox}-${n}`, fromName: from.name, fromEmail: from.email, fromPhone: from.phone, body, receivedAt },
  });
  return m;
}
const mock = async <T>(path: string, body?: object): Promise<T> =>
  (await fetch(`${MOCKS}${path}`, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : undefined)).json() as Promise<T>;
type Stats = {
  hubspot: { contacts: Record<string, string>[]; deals: Record<string, string>[]; duplicateCreates: { contacts: unknown[]; deals: unknown[] }; rejected429: number };
  slack: { messages: { metadata?: { event_payload?: { leadId?: string } } }[] };
  followups: { byRecipient: Record<string, number> };
};
const stats = () => mock<Stats>("/_stats");
const contacts = () => db().contact.count({ where: { sandboxId: sandbox } });

beforeAll(async () => {
  tenantId = (await defaultTenant()).id;
  setDeps({ llm });
});
afterAll(async () => {
  await mock("/_faults", { hubspot429: 0, slackHistoryFail: false });
  await db().contact.deleteMany({ where: { sandboxId: sandbox } });
  await db().inboundMessage.deleteMany({ where: { sandboxId: sandbox } });
  await db().outbox.deleteMany({ where: { sandboxId: sandbox } });
  await closeDeps();
  await closeQueue();
  await closeDb();
});

describe("one person, two messages at the same moment", () => {
  it("by the same email: one contact, the other message merged", async () => {
    const email = `same.${sandbox}@studio-one.example`;
    const a = await message("form", { name: "Lena Ortiz", email }, x({ company: "Studio One" }));
    const b = await message("email", { name: "Lena Ortiz", email }, x({ company: "Studio One" }));
    await Promise.all([runLead(a.id), runLead(b.id)]);
    expect(await contacts()).toBe(1);
    const leads = await db().lead.findMany({ where: { sandboxId: sandbox, messageId: { in: [a.id, b.id] } } });
    expect(leads.map((l) => l.merged).sort()).toEqual([false, true]);
    expect(leads.find((l) => l.merged)!.mergedBy).toBe("email");
  });

  it("by a similar name and the same company, on different channels (no shared key: only the lock prevents two)", async () => {
    const before = await contacts();
    const a = await message("whatsapp", { name: "Dr. Omar Haddad", phone: `+1555019${String(Date.now()).slice(-4)}` }, x({ company: "Haddad Physio" }));
    const b = await message("form", { name: "Omar Hadad", email: `omar.${sandbox}@mailbox.example` }, x({ company: "Haddad Physio Clinic" }));
    await Promise.all([runLead(a.id), runLead(b.id)]);
    expect(await contacts()).toBe(before + 1);
    const merged = await db().lead.findFirst({ where: { messageId: { in: [a.id, b.id] }, merged: true } });
    expect(merged?.mergedBy).toBe("fuzzy");
  });
});

describe("many similar names", () => {
  // Found by the 1,000-lead load test: the candidate query took any 50 rows, so with more than 50 similar names
  // the contact with the same phone could be left out, and creating a new one hit the unique index on every retry.
  it("the contact with the same phone is found among more than 50 similar names", async () => {
    const phone = "+12995550199";
    for (let i = 0; i < 60; i++) {
      await db().contact.create({
        data: { tenantId, sandboxId: sandbox, key: `sim-${sandbox}-${i}`, nameNorm: `ava abbot${String.fromCharCode(97 + (i % 26))}${i}`, name: `Ava Abbot ${i}`, lastInboundAt: new Date() },
      });
    }
    const target = await message("whatsapp", { name: "Ava Abbott", phone }, x());
    await runLead(target.id); // created after the 60 look-alikes, so an unordered LIMIT 50 can miss it
    const again = await message("form", { name: "Ava Abbott", email: `ava.${sandbox}@abbott-studio.example`, phone }, x());
    await runLead(again.id);
    const lead = await db().lead.findUniqueOrThrow({ where: { messageId: again.id } });
    expect({ merged: lead.merged, by: lead.mergedBy }).toEqual({ merged: true, by: "phone" });
  });
});

describe("follow-ups", () => {
  it("a reply stops the rest of the sequence", async () => {
    const email = `reply.${sandbox}@kiln-bakery.example`;
    const first = await message("form", { name: "Ines Moreau", email }, x({ company: "Kiln Bakery" }));
    await runLead(first.id);
    const fus = await db().followup.findMany({ where: { contact: { sandboxId: sandbox, emailNorm: email } }, orderBy: { n: "asc" } });
    expect(fus.map((f) => [f.n, f.state, f.channel, f.recipient])).toEqual([[1, "scheduled", "form", email], [2, "scheduled", "form", email], [3, "scheduled", "form", email]]);

    expect((await sendFollowup(fus[0]!.id)).outcome).toBe("sent"); // day 0
    const reply = await message("email", { name: "Ines Moreau", email }, x({ company: "Kiln Bakery", need: "Following up on my request" }));
    await runLead(reply.id);
    expect((await sendFollowup(fus[1]!.id)).outcome).toBe("stopped"); // day 2
    expect((await sendFollowup(fus[2]!.id)).outcome).toBe("stopped"); // day 5
    expect((await sendFollowup(fus[0]!.id)).outcome).toBe("not-scheduled"); // a re-delivered job sends nothing
    expect((await stats()).followups.byRecipient[email]).toBe(1);
    const after = await db().followup.findMany({ where: { id: { in: fus.map((f) => f.id) } }, orderBy: { n: "asc" } });
    expect(after.map((f) => f.stoppedReason)).toEqual([null, "lead replied", "lead replied"]);
  });

  it("a follow-up whose send died mid-flight is not sent again", async () => {
    const email = `stuck.${sandbox}@north-dental.example`;
    const m = await message("form", { name: "Kai Berg", email }, x({ company: "North Dental" }));
    await runLead(m.id);
    const f = await db().followup.findFirstOrThrow({ where: { contact: { sandboxId: sandbox, emailNorm: email }, n: 1 } });
    // a worker claimed it a minute ago and died: we can't know whether the message went out
    await db().outbox.create({ data: { idempotencyKey: `followup:${f.id}`, kind: "followup", tenantId, sandboxId: sandbox, payload: {}, state: "sending", sendingSince: new Date(Date.now() - 60_000) } });
    expect((await sendFollowup(f.id)).outcome).toBe("skipped-unknown");
    expect((await stats()).followups.byRecipient[email]).toBeUndefined();
    expect((await db().followup.findUniqueOrThrow({ where: { id: f.id } })).state).toBe("stopped");
  });
});

describe("HubSpot", () => {
  it("waits out 429s: the lead still syncs, exactly once", async () => {
    const email = `limit.${sandbox}@harbor-gym.example`;
    const m = await message("form", { name: "Noor Saleh", email }, x({ company: "Harbor Gym" }));
    await runLead(m.id);
    const lead = await db().lead.findUniqueOrThrow({ where: { messageId: m.id } });
    const before = (await stats()).hubspot.rejected429;
    await mock("/_faults", { hubspot429: 3 });
    for (let i = 0; i < 10; i++) {
      await syncCrmBatch();
      if ((await db().outbox.findUnique({ where: { idempotencyKey: `crm:${lead.id}` } }))?.state === "sent") break;
    }
    expect((await db().outbox.findUniqueOrThrow({ where: { idempotencyKey: `crm:${lead.id}` } })).state).toBe("sent");
    const s = await stats();
    expect(s.hubspot.rejected429 - before).toBeGreaterThanOrEqual(3);
    expect(s.hubspot.contacts.filter((c) => c.lr_key === email)).toHaveLength(1);
    expect(s.hubspot.duplicateCreates.contacts).toHaveLength(0);
    expect((await db().contact.findFirstOrThrow({ where: { sandboxId: sandbox, emailNorm: email } })).crmId).toBeTruthy();
  }, 30_000);

  it("a batch whose worker died after HubSpot answered is sent again later, and creates nothing twice", async () => {
    const email = `crash.${sandbox}@north-dental.example`;
    const m = await message("form", { name: "Ines Moro", email }, x({ company: "North Dental" }));
    await runLead(m.id);
    const key = `crm:${(await db().lead.findUniqueOrThrow({ where: { messageId: m.id } })).id}`;
    await syncCrmBatch();
    expect((await db().outbox.findUniqueOrThrow({ where: { idempotencyKey: key } })).state).toBe("sent");
    // As if the worker was killed after HubSpot's answer but before it recorded "sent": stuck in `sending`.
    await db().outbox.update({ where: { idempotencyKey: key }, data: { state: "sending", sendingSince: new Date(Date.now() - 120_000) } });
    await syncCrmBatch();
    expect((await db().outbox.findUniqueOrThrow({ where: { idempotencyKey: key } })).state).toBe("sent");
    const s = await stats();
    expect(s.hubspot.contacts.filter((c) => c.lr_key === email)).toHaveLength(1);
    expect(s.hubspot.duplicateCreates.contacts).toHaveLength(0);
    expect(s.hubspot.duplicateCreates.deals).toHaveLength(0);
  }, 30_000);
});

describe("HubSpot deals: one per request", () => {
  const day = 86_400_000;
  const sync = async (id: string) => {
    for (let i = 0; i < 10; i++) {
      await syncCrmBatch();
      if ((await db().outbox.findUnique({ where: { idempotencyKey: `crm:${id}` } }))?.state === "sent") return;
    }
    throw new Error("crm row never sent");
  };
  const lead = async (from: { name?: string; email?: string }, need: string, at: Date) => {
    const m = await message("email", from, x({ company: "Becker Bikes", need }), at);
    await runLead(m.id);
    await sync((await db().lead.findUniqueOrThrow({ where: { messageId: m.id } })).id);
  };

  it("a reply within the gap updates the Deal; a new ask after the gap opens a second Deal, each with a stage once", async () => {
    const email = `deals.${sandbox}@becker-bikes.example`;
    const t0 = Date.now() - 30 * day;
    await lead({ name: "Tom Becker", email }, "A new website for the bike shop", new Date(t0));
    await lead({ name: "Tom Becker", email }, "Can the website show stock?", new Date(t0 + 2 * day));
    await lead({ name: "Tom Becker", email }, "An online shop for spare parts", new Date(t0 + (2 + config().DEAL_GAP_DAYS + 1) * day));

    const c = await db().contact.findFirstOrThrow({ where: { sandboxId: sandbox, emailNorm: email } });
    const s = await stats();
    const deals = s.hubspot.deals.filter((d) => d.lr_deal_key?.startsWith(c.key));
    expect(deals.map((d) => d.lr_deal_key).sort()).toEqual([c.key, `${c.key}:2`]);
    expect(deals.find((d) => d.lr_deal_key === c.key)?.description).toBe("Can the website show stock?");
    expect(deals.find((d) => d.lr_deal_key === `${c.key}:2`)?.description).toBe("An online shop for spare parts");
    expect(deals.every((d) => d.dealstage && d.pipeline)).toBe(true);
    expect(s.hubspot.contacts.filter((x) => x.lr_key === c.key)).toHaveLength(1);
    expect(s.hubspot.duplicateCreates.deals).toHaveLength(0);
    expect(c.crmDealKey).toBe(`${c.key}:2`);
  }, 60_000);

  it("re-running the step for the same message (a retry) never opens another Deal", async () => {
    const email = `retry.${sandbox}@becker-bikes.example`;
    const at = new Date(Date.now() - 40 * 86_400_000);
    await lead({ name: "Ana Kovac", email }, "A booking page", at);
    const later = new Date(at.getTime() + 20 * 86_400_000);
    const c = await db().contact.findFirstOrThrow({ where: { sandboxId: sandbox, emailNorm: email } });
    expect(await dealFor(c.id, c.key, later)).toBe(`${c.key}:2`);
    expect(await dealFor(c.id, c.key, later)).toBe(`${c.key}:2`);
    // An older message processed late belongs to the current Deal too.
    expect(await dealFor(c.id, c.key, at)).toBe(`${c.key}:2`);
  }, 30_000);
});

describe("crash recovery", () => {
  it("a Slack alert that went out before the crash is found, not posted again; finished steps are skipped", async () => {
    const m = await message("whatsapp", { name: "Rafa Lim", phone: `+1555018${String(Date.now()).slice(-4)}` }, x({ company: "Lim Motors", score: 91 }));
    const calls = llm.calls;
    const first = await runLead(m.id);
    expect(first.tier).toBe("hot");
    const lid = `whatsapp:${m.externalId}`;
    const alerts = async () => (await stats()).slack.messages.filter((s) => s.metadata?.event_payload?.leadId === lid).length;
    expect(await alerts()).toBe(1);

    // The worker posted, then died before recording "sent": the row is stuck in `sending`, the step unfinished.
    await db().outbox.update({ where: { idempotencyKey: `slack:${first.leadId}` }, data: { state: "sending", sendingSince: new Date(Date.now() - 60_000) } });
    await db().leadStep.update({ where: { leadId_step: { leadId: first.leadId!, step: "notify" } }, data: { state: "running" } });
    await db().leadStep.update({ where: { leadId_step: { leadId: first.leadId!, step: "sheet" } }, data: { state: "pending" } });
    await db().inboundMessage.update({ where: { id: m.id }, data: { status: "processing" } });

    await runLead(m.id); // the retried job
    expect(await alerts()).toBe(1);
    const step = await db().leadStep.findUniqueOrThrow({ where: { leadId_step: { leadId: first.leadId!, step: "notify" } } });
    expect(step.detail).toEqual({ result: "reconciled" });
    expect((await db().outbox.findUniqueOrThrow({ where: { idempotencyKey: `slack:${first.leadId}` } })).state).toBe("sent");
    expect(llm.calls - calls).toBe(1); // extract was already done: the model was not asked again
    expect((await db().leadStep.findUniqueOrThrow({ where: { leadId_step: { leadId: first.leadId!, step: "sheet" } } })).detail).toEqual({ result: "already-sent" });
  });

  it("when Slack won't show its history, a stale alert is retried later, never posted twice", async () => {
    const m = await message("whatsapp", { name: "Yara Nunes", phone: `+1555015${String(Date.now()).slice(-4)}` }, x({ company: "Nunes Surf", score: 90 }));
    const first = await runLead(m.id);
    const lid = `whatsapp:${m.externalId}`;
    const alerts = async () => (await stats()).slack.messages.filter((s) => s.metadata?.event_payload?.leadId === lid).length;
    await db().outbox.update({ where: { idempotencyKey: `slack:${first.leadId}` }, data: { state: "sending", sendingSince: new Date(Date.now() - 60_000) } });
    await db().leadStep.update({ where: { leadId_step: { leadId: first.leadId!, step: "notify" } }, data: { state: "running" } });
    await db().inboundMessage.update({ where: { id: m.id }, data: { status: "processing" } });
    await mock("/_faults", { slackHistoryFail: true });
    try {
      await expect(runLead(m.id)).rejects.toThrow(/conversations.history/);
    } finally {
      await mock("/_faults", { slackHistoryFail: false });
    }
    expect(await alerts()).toBe(1);
    await runLead(m.id); // the job's next attempt, once Slack answers again
    expect(await alerts()).toBe(1);
    expect((await db().leadStep.findUniqueOrThrow({ where: { leadId_step: { leadId: first.leadId!, step: "notify" } } })).detail).toEqual({ result: "reconciled" });
  });

  it("a stale claim whose send never happened is sent (once)", async () => {
    const key = `test:${sandbox}:stale`;
    await db().outbox.create({ data: { idempotencyKey: key, kind: "slack", tenantId, sandboxId: sandbox, payload: {}, state: "sending", sendingSince: new Date(Date.now() - 60_000) } });
    let sends = 0;
    const o = { kind: "slack" as const, tenantId, sandboxId: sandbox, payload: {} };
    expect(await sendOnce(key, o, async () => { sends++; return "id-1"; }, async () => null)).toBe("sent");
    expect(await sendOnce(key, o, async () => { sends++; return "id-2"; }, async () => null)).toBe("already-sent");
    expect(sends).toBe(1);
  });

  it("a fresh claim held by a worker that died: the retry waits until it is stale, checks, then sends once", async () => {
    // The worker-kill load run: a worker died holding a sheet claim, and the job's quick retries all hit "busy" and
    // dead-lettered the lead. Now the retry waits the claim out instead of failing.
    const key = `test:${sandbox}:dead-holder`;
    await db().outbox.create({ data: { idempotencyKey: key, kind: "sheet", tenantId, sandboxId: sandbox, payload: {}, state: "sending", sendingSince: new Date() } });
    let sends = 0, checks = 0;
    const o = { kind: "sheet" as const, tenantId, sandboxId: sandbox, payload: {}, staleMs: 600 };
    const t0 = Date.now();
    expect(await sendOnce(key, o, async () => { sends++; return "row-1"; }, async () => { checks++; return null; })).toBe("sent");
    expect(Date.now() - t0).toBeGreaterThanOrEqual(500); // it waited for the claim to turn stale
    expect([sends, checks]).toEqual([1, 1]);
  });

  it("a claim held by a live sender that finishes meanwhile: the waiting retry sends nothing", async () => {
    const key = `test:${sandbox}:live-holder`;
    await db().outbox.create({ data: { idempotencyKey: key, kind: "sheet", tenantId, sandboxId: sandbox, payload: {}, state: "sending", sendingSince: new Date() } });
    setTimeout(() => { db().outbox.update({ where: { idempotencyKey: key }, data: { state: "sent", providerId: "row-live" } }).then(() => undefined, () => undefined); }, 200); // a Prisma query only runs once something takes its result
    let sends = 0;
    const o = { kind: "sheet" as const, tenantId, sandboxId: sandbox, payload: {}, staleMs: 600 };
    expect(await sendOnce(key, o, async () => { sends++; return "row-2"; }, async () => null)).toBe("already-sent");
    expect(sends).toBe(0);
  });
});
