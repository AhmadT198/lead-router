// Milestone 5 checks for the demo clock, against the local stack and the mocks:
//   - skip ahead sends what is due on the sandbox clock; a reply stops the rest
//   - a contact made after a skip gets due dates on the sandbox clock (day 2 is not already past)
//   - "reply as lead" goes through the real WhatsApp signature check
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { InboundMessage, LeadExtraction } from "@lr/core";
import { closeDb, db } from "@lr/db";
import { closeDeps, closeQueue, config, defaultTenant, runLead, setDeps, simulateWhatsapp, skipAhead } from "../src";

const run = Date.now().toString(36);
const digits = String(Math.floor(Math.random() * 10_000)).padStart(4, "0"); // a phone of its own each run: the mock counts sends per recipient
const sandboxes = [`t-${run}-a`, `t-${run}-b`];
const DAY = config().FOLLOWUP_UNIT_SECONDS * 1000;
const extraction: LeadExtraction = {
  name: "Mira Holm", company: "Holm Ceramics", email: null, phone: null, need: "An online shop for our pottery", budget: { amount: 2500, currency: "USD" },
  timeline: null, urgency: "medium", language: "en", score: 55, reason: "test", suggestedReply: "Thanks, Mira! We'll be in touch.", isSpam: false,
};
setDeps({ llm: { async extract(_m: InboundMessage) { return { value: extraction, model: "test:fixed" }; } } });
const sentTo = async (phone: string) => ((await (await fetch(`${config().MOCK_BASE_URL}/_stats`)).json()) as { followups: { byRecipient: Record<string, number> } }).followups.byRecipient[phone] ?? 0;

async function say(sandbox: string, phone: string, text: string) {
  const r = await simulateWhatsapp(sandbox, { name: "Mira Holm", phone, text });
  expect(r.status).toBe(200);
  const id = ((await r.json()) as { results: { messageId: string }[] }).results[0]!.messageId;
  await runLead(id); // what the worker would do with the queued job
}
const outcomes = (r: { outcome: string }[]) => r.map((x) => x.outcome);

// These boards test the clock on Auto-send; Require approval has its own tests (demo-flows.test.ts).
beforeAll(async () => {
  const t = await defaultTenant();
  for (const id of sandboxes) await db().sandbox.upsert({ where: { id }, create: { id, tenantId: t.id, sendMode: "auto" }, update: { sendMode: "auto" } });
});

afterAll(async () => {
  for (const s of sandboxes) {
    await db().contact.deleteMany({ where: { sandboxId: s } });
    await db().inboundMessage.deleteMany({ where: { sandboxId: s } });
    await db().outbox.deleteMany({ where: { sandboxId: s } });
    await db().sandbox.deleteMany({ where: { id: s } });
  }
  await closeDeps();
  await closeQueue();
  await closeDb();
});

describe("skip ahead", () => {
  it("sends day 0, then day 2 after a skip; a reply stops day 5", async () => {
    const [s] = sandboxes as [string];
    const phone = `+1555017${digits}`;
    await say(s, phone, "Hi, Holm Ceramics here! We'd love an online shop for our pottery, about $2.5k.");
    expect(outcomes((await skipAhead(s, 0)).followups)).toEqual(["sent"]); // day 0 is due at once
    expect(outcomes((await skipAhead(s, DAY)).followups)).toEqual([]); // day 1: nothing
    expect(outcomes((await skipAhead(s, DAY)).followups)).toEqual(["sent"]); // day 2
    await say(s, phone, "Sorry for the delay, yes, a call on Thursday works."); // reply as lead
    expect(outcomes((await skipAhead(s, 3 * DAY)).followups)).toEqual(["stopped"]); // day 5
    expect(await sentTo(phone)).toBe(2);
  });

  it("due dates for a contact made after a skip are on the sandbox clock", async () => {
    const [, s] = sandboxes as [string, string];
    await skipAhead(s, 2 * DAY);
    const phone = `+1555016${digits}`;
    await say(s, phone, "Hello from Holm Ceramics, interested in an online shop, about $2.5k.");
    const r = await skipAhead(s, 0);
    expect(outcomes(r.followups)).toEqual(["sent"]); // day 0 only, not day 2
    const fus = await db().followup.findMany({ where: { sandboxId: s }, orderBy: { n: "asc" } });
    expect(fus.map((f) => f.state)).toEqual(["sent", "scheduled", "scheduled"]);
    expect(Math.round((fus[1]!.dueAt.getTime() - fus[0]!.dueAt.getTime()) / DAY)).toBe(2);
  });
});
