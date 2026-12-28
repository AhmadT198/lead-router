// The demo API (/api/demo/*), called the way the Next routes call it, against the local stack and the mocks:
//   - the sandbox comes only from the cookie this server set; a header or a forged cookie can't pick someone else's
//   - one visitor never sees or replies as another visitor's leads
//   - the same submission twice is one message ("duplicate"), a preset twice from one person is merged
//   - the whole demo script: send, merge, skip ahead, reply, the rest stopped; reset clears the board
import { afterAll, describe, expect, it, vi } from "vitest";
import type { InboundMessage, LeadExtraction } from "@lr/core";
import { closeDb, db } from "@lr/db";
import fixtures from "../../../fixtures/demo-samples.json" with { type: "json" };
import {
  closeDeps, closeQueue, clearSandbox, demoNotSpamPost, demoReplyPost, demoResetPost, demoRulesPost, demoSendPost, demoStateGet, demoSkipPost, runLead, SANDBOX_COOKIE, setDeps,
} from "../src";

const answers = new Map((fixtures.leads as { message: { body: string }; extraction?: LeadExtraction }[]).filter((f) => f.extraction).map((f) => [f.message.body, f.extraction!]));
const fallback: LeadExtraction = {
  name: null, company: null, email: null, phone: null, need: "Not sure", budget: null, timeline: null, urgency: "low", language: "en",
  score: 20, reason: "test", suggestedReply: "Thanks for writing.", isSpam: false,
};
setDeps({ llm: { async extract(m: InboundMessage) { return { value: answers.get(m.body) ?? fallback, model: "test:fixed" }; } } });

const made: string[] = [];
const BASE = "http://localhost:3000/api/demo";
const cookieOf = (r: Response) => {
  const c = r.headers.get("set-cookie")?.match(new RegExp(`${SANDBOX_COOKIE}=([^;]+)`))?.[1];
  if (c) made.push(c);
  return c;
};
const post = (path: string, body: unknown, cookie?: string, headers: Record<string, string> = {}) =>
  new Request(`${BASE}/${path}`, {
    method: "POST", body: JSON.stringify(body),
    headers: { "content-type": "application/json", ...(cookie ? { cookie: `${SANDBOX_COOKIE}=${cookie}` } : {}), ...headers },
  });
const get = (cookie?: string) => new Request(`${BASE}/state`, { headers: cookie ? { cookie: `${SANDBOX_COOKIE}=${cookie}` } : {} });

type State = {
  inFlight: number; offsetMs: number; unitSeconds: number;
  contacts: { id: string; name: string | null; messages: { lead: { tier: string; merged: boolean } | null; steps: { step: string; state: string }[] }[]; followups: { n: number; state: string; stoppedReason: string | null }[] }[];
  filtered: unknown[]; pending: unknown[];
};
const state = async (cookie: string) => (await (await demoStateGet(get(cookie))).json()) as State;

/** Sends, then runs the queued job here (what the worker would do). New boards run on Auto-send (see demo-flows for approval). */
async function send(body: object, cookie?: string) {
  const r = await demoSendPost(post("send", { submissionId: crypto.randomUUID(), ...body }, cookie));
  const out = (await r.json()) as { ok: boolean; result?: { status: string; messageId: string | null }; error?: string };
  const fresh = cookieOf(r);
  if (fresh) await demoRulesPost(post("rules", { sendMode: "auto" }, fresh));
  const c = fresh ?? cookie;
  if (out.result?.messageId) await runLead(out.result.messageId);
  return { r, out, cookie: c! };
}

afterAll(async () => {
  for (const s of made) await clearSandbox(s);
  await closeDeps();
  await closeQueue();
  await closeDb();
});

describe("the board while a lead is moving", () => {
  it("a lead that gets its contact while the board is being read is never missing from it", async () => {
    const r = await demoSendPost(post("send", { submissionId: crypto.randomUUID(), channel: "whatsapp", presetId: "D01" }));
    const c = cookieOf(r)!, { result } = (await r.json()) as { result: { messageId: string } };
    const table = db().inboundMessage, read = table.findMany.bind(table);
    const spy = vi.spyOn(table, "findMany").mockImplementationOnce(((a: Parameters<typeof read>[0]) => runLead(result.messageId).then(() => read(a))) as never);
    const s = await state(c);
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
    expect([...s.pending, ...s.contacts.flatMap((x) => x.messages)]).toHaveLength(1);
  });
});

describe("the sandbox cookie", () => {
  it("state without a cookie is empty and makes no sandbox", async () => {
    const r = await demoStateGet(get());
    expect(r.headers.get("set-cookie")).toBeNull();
    expect(((await r.json()) as State).contacts).toEqual([]);
  });

  it("a first send sets an httpOnly cookie with 128 random bits; the x-lr-sandbox header is ignored", async () => {
    const r = await demoSendPost(post("send", { submissionId: crypto.randomUUID(), channel: "whatsapp", presetId: "D01" }, undefined, { "x-lr-sandbox": "victim" }));
    expect(r.status).toBe(200);
    const set = r.headers.get("set-cookie")!;
    expect(set).toMatch(/HttpOnly/);
    expect(set).toMatch(/SameSite=Lax/);
    const id = cookieOf(r)!;
    expect(id).toMatch(/^[a-f0-9]{32}$/);
    expect(await db().inboundMessage.count({ where: { sandboxId: "victim" } })).toBe(0);
    expect(await db().inboundMessage.count({ where: { sandboxId: id } })).toBe(1);
  });

  it("a forged cookie that isn't one of ours gets a fresh sandbox instead", async () => {
    for (const forged of ["abc", "victim", "A".repeat(32), "0".repeat(31), "../etc"]) {
      const r = await demoSendPost(new Request(`${BASE}/send`, {
        method: "POST", body: JSON.stringify({ submissionId: crypto.randomUUID(), channel: "email", presetId: "D07" }),
        headers: { "content-type": "application/json", cookie: `${SANDBOX_COOKIE}=${forged}` },
      }));
      const fresh = cookieOf(r);
      expect(fresh).toMatch(/^[a-f0-9]{32}$/);
      expect(fresh).not.toBe(forged);
    }
    expect(await db().inboundMessage.count({ where: { sandboxId: { in: ["abc", "victim"] } } })).toBe(0);
  });

  it("POSTs must be JSON", async () => {
    const r = await demoSkipPost(new Request(`${BASE}/skip`, { method: "POST", body: "x=1", headers: { "content-type": "application/x-www-form-urlencoded" } }));
    expect(r.status).toBe(415);
  });

  it("one visitor can't see or reply as another visitor's lead", async () => {
    const a = await send({ channel: "whatsapp", presetId: "D01" });
    const b = await send({ channel: "email", presetId: "D06" });
    const sa = await state(a.cookie);
    const sb = await state(b.cookie);
    expect(sa.contacts.map((c) => c.name)).toEqual(["Demo user 1"]);
    expect(sb.contacts.map((c) => c.name)).toEqual(["Demo user 4"]);
    const r = await demoReplyPost(post("reply", { contactId: sa.contacts[0]!.id }, b.cookie));
    expect(r.status).toBe(404);
  });
});

describe("sending", () => {
  it("the same submission twice is one message; checks the fields of free text", async () => {
    const submissionId = crypto.randomUUID();
    const first = await send({ submissionId, channel: "form", presetId: "D04" });
    const again = await demoSendPost(post("send", { submissionId, channel: "form", presetId: "D04" }, first.cookie));
    expect(((await again.json()) as { result: { status: string } }).result.status).toBe("duplicate");
    const bad = await demoSendPost(post("send", { submissionId: crypto.randomUUID(), channel: "whatsapp", text: "Hi there" }, first.cookie));
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { field: string }).field).toBe("phone");
    const unknown = await demoSendPost(post("send", { submissionId: crypto.randomUUID(), channel: "form", presetId: "F02" }, first.cookie));
    expect(unknown.status).toBe(400); // only the listed presets
    expect((await state(first.cookie)).contacts).toHaveLength(1);
  });

  it("a message of your own always needs the live model: with the stand-in it is refused, and the page says why", async () => {
    // These tests run with AI_MODE=mock (vitest.config.ts): free text is off, but a missing field is still named first.
    const first = await send({ channel: "form", presetId: "D04" });
    const missing = await demoSendPost(post("send", { submissionId: crypto.randomUUID(), channel: "whatsapp", text: "Hi there" }, first.cookie));
    expect(missing.status).toBe(400);
    const off = await demoSendPost(post("send", { submissionId: crypto.randomUUID(), channel: "whatsapp", phone: "+1 555 0100 990", text: "Hi there" }, first.cookie));
    expect(off.status).toBe(403);
    expect(((await off.json()) as { code: string }).code).toBe("mock");
    const s = (await state(first.cookie)) as unknown as { freeText: boolean; freeTextCode: string; freeTextWhy: string };
    expect([s.freeText, s.freeTextCode]).toEqual([false, "mock"]);
    expect(s.freeTextWhy).toMatch(/Live AI is off/);
    expect((await state(first.cookie)).contacts).toHaveLength(1); // nothing was added
  });

  it("Not spam without a board, or on one that is gone, says so instead of claiming it worked", async () => {
    const s = await send({ channel: "whatsapp", presetId: "D03" });
    const leadId = (await state(s.cookie) as unknown as { filtered: { lead: { id: string } }[] }).filtered[0]!.lead.id;
    const none = await demoNotSpamPost(post("not-spam", { leadId }));
    cookieOf(none);
    expect(none.status).toBe(404);
    await clearSandbox(s.cookie);
    expect((await demoNotSpamPost(post("not-spam", { leadId }, s.cookie))).status).toBe(404);
  });

  it("spam goes to the filtered list, not the board", async () => {
    const s = await send({ channel: "whatsapp", presetId: "D03" });
    const st = await state(s.cookie);
    expect(st.contacts).toEqual([]);
    expect(st.filtered).toHaveLength(1);
  });
});

describe("skip ahead to the next follow-up", () => {
  it("lands just past day 5 after day 2 (two 2-day skips would stop at day 4)", async () => {
    const { cookie } = await send({ channel: "whatsapp", presetId: "D01" });
    await demoSkipPost(post("skip", {}, cookie)); // day 2: day 0 and day 2 go
    await demoSkipPost(post("skip", { to: "next" }, cookie));
    let st = await state(cookie);
    expect(st.contacts[0]!.followups.map((f) => f.state)).toEqual(["sent", "sent", "sent"]);
    const day = st.unitSeconds * 1000;
    expect(st.offsetMs).toBeGreaterThanOrEqual(5 * day);
    expect(st.offsetMs).toBeLessThan(5 * day + 3000);
  });
});

describe("the demo script", () => {
  it("send, skip ahead, reply, the rest stopped, same person by form merged; reset clears it", async () => {
    const { cookie } = await send({ channel: "whatsapp", presetId: "D01" });
    let st = await state(cookie);
    expect(st.contacts[0]!.messages[0]!.lead!.tier).toBe("hot");
    expect(st.contacts[0]!.messages[0]!.steps.map((s) => s.step).sort()).toEqual(["crm", "dedupe", "extract", "notify", "schedule", "sheet"]);
    expect(st.inFlight).toBe(0);

    await demoSkipPost(post("skip", {}, cookie)); // day 0 and day 2 go
    st = await state(cookie);
    expect(st.contacts[0]!.followups.map((f) => f.state)).toEqual(["sent", "sent", "scheduled"]);

    const r = await demoReplyPost(post("reply", { contactId: st.contacts[0]!.id }, cookie));
    const reply = (await r.json()) as { channel: string; result: { messageId: string } };
    expect(reply.channel).toBe("whatsapp");
    await runLead(reply.result.messageId);
    await demoSkipPost(post("skip", {}, cookie)); // day 4: day 5 not yet
    await demoSkipPost(post("skip", {}, cookie)); // day 6
    st = await state(cookie);
    expect(st.contacts[0]!.followups.map((f) => [f.state, f.stoppedReason])).toEqual([["sent", null], ["sent", null], ["stopped", "lead replied"]]);

    await send({ channel: "form", presetId: "D02" }, cookie); // same phone, now by form: merged into the same contact
    st = await state(cookie);
    expect(st.contacts).toHaveLength(1);
    expect(st.contacts[0]!.messages.map((m) => m.lead!.merged)).toEqual([false, true, true]);

    const reset = await demoResetPost(post("reset", {}, cookie));
    const fresh = cookieOf(reset)!;
    expect(fresh).not.toBe(cookie);
    expect((await state(cookie)).contacts).toEqual([]);
    expect(await db().sandbox.count({ where: { id: cookie } })).toBe(0);
  });
});
