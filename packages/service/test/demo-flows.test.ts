// Every path through the demo (docs/demo-flows.md draws them), called the way the Next routes call them:
//   - each sample lands as its kind; the same sample twice merges; a double submit is one message
//   - skip, skip to the next follow-up (for the lead the button names), reply before and after day 5
//   - Start over from any state, also while a lead is still running; a stale tab can't touch the new board
//   - the full script three times in a row gives the same board each time
//   - random orders of actions (fixed seeds) keep the board's rules after every step
// DEMO_FLOW_SEQS=200 runs more random sequences than the default 40.
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import type { InboundMessage, LeadExtraction } from "@lr/core";
import { closeDb, db, Prisma } from "@lr/db";
import fixtures from "../../../fixtures/demo-samples.json" with { type: "json" };
import {
  closeDeps, closeQueue, clearSandbox, sweepOrphans, demoFollowupPost, demoReplyPost, demoResetPost, demoRulesPost, demoSendPost, demoSkipPost, demoStateGet, runLead,
  SANDBOX_COOKIE, setDeps,
} from "../src";

type Sample = { id: string; message: { channel: string; body: string; from: { name?: string } }; extraction?: LeadExtraction };
const SAMPLES = fixtures.leads as Sample[];
const byId = new Map(SAMPLES.map((s) => [s.id, s]));
const answers = new Map(SAMPLES.filter((f) => f.extraction).map((f) => [f.message.body, f.extraction!]));
const fallback: LeadExtraction = {
  name: null, company: null, email: null, phone: null, need: "Not sure", budget: null, timeline: null, urgency: "low", language: "en",
  score: 20, reason: "test", suggestedReply: "Thanks for writing.", isSpam: false,
};
const fixedLlm = { async extract(m: InboundMessage) { return { value: answers.get(m.body) ?? fallback, model: "test:fixed" }; } };
setDeps({ llm: fixedLlm });
afterEach(() => { setDeps({ llm: fixedLlm }); });

const made: string[] = [];
const BASE = "http://localhost:3000/api/demo";
const cookieOf = (r: Response) => {
  const c = r.headers.get("set-cookie")?.match(new RegExp(`${SANDBOX_COOKIE}=([^;]+)`))?.[1];
  if (c) made.push(c);
  return c;
};
const post = (path: string, body: unknown, cookie?: string) =>
  new Request(`${BASE}/${path}`, {
    method: "POST", body: JSON.stringify(body),
    headers: { "content-type": "application/json", ...(cookie ? { cookie: `${SANDBOX_COOKIE}=${cookie}` } : {}) },
  });

type Followup = { id: string; n: number; state: "scheduled" | "sent" | "stopped"; stoppedReason: string | null; approval: "pending" | "approved" | "rejected"; text: string; originalText: string | null };
type Contact = {
  id: string; name: string | null; repliedAt: string | null; followups: Followup[];
  messages: { lead: { tier: string | null; merged: boolean } | null; steps: { step: string; state: string }[] }[];
};
type Rules = { scoring: string[]; writing: string[]; sendMode: "auto" | "approval"; scoringDefault: boolean; writingDefault: boolean };
type State = { offsetMs: number; unitSeconds: number; rules: Rules; contacts: Contact[]; filtered: unknown[]; pending: unknown[] };
const state = async (cookie: string) =>
  (await (await demoStateGet(new Request(`${BASE}/state`, { headers: { cookie: `${SANDBOX_COOKIE}=${cookie}` } }))).json()) as State;

/**
 * The timing flows below test the clock, skip and reply on Auto-send (a demo board starts on Require approval,
 * which the "approval" tests cover). A new board is switched before its first lead is processed.
 */
const setMode = (cookie: string, sendMode: "auto" | "approval") => demoRulesPost(post("rules", { sendMode }, cookie));
const decide = (cookie: string, body: { id: string; action: "approve" | "edit" | "reject"; text?: string }) => demoFollowupPost(post("followup", body, cookie));

/** Sends a sample, then runs the queued job here (what the worker would do). */
async function send(presetId: string, cookie?: string, submissionId: string = crypto.randomUUID(), mode: "auto" | "approval" = "auto") {
  const s = byId.get(presetId)!;
  const r = await demoSendPost(post("send", { submissionId, channel: s.message.channel, presetId }, cookie));
  const out = (await r.json()) as { ok: boolean; result?: { status: string; messageId: string | null } };
  const fresh = cookieOf(r);
  const c = fresh ?? cookie!;
  if (fresh && mode === "auto") await setMode(c, "auto");
  if (out.result?.messageId && out.result.status === "queued") await runLead(out.result.messageId);
  return { status: r.status, out, cookie: c };
}
const skip = (cookie: string, body: object = {}) => demoSkipPost(post("skip", body, cookie));
async function reply(cookie: string, contactId: string) {
  const r = await demoReplyPost(post("reply", { contactId }, cookie));
  const out = (await r.json()) as { result?: { messageId: string | null } };
  if (out.result?.messageId) await runLead(out.result.messageId);
  return r.status;
}
async function reset(cookie: string, mode: "auto" | "approval" = "auto") {
  const r = await demoResetPost(post("reset", {}, cookie));
  const c = cookieOf(r)!;
  if (mode === "auto") await setMode(c, "auto");
  return { status: r.status, cookie: c };
}
const notify = (c: Contact, i = 0) => c.messages[i]!.steps.find((s) => s.step === "notify")?.state;
const days = (c: Contact) => c.followups.map((f) => f.state);

afterAll(async () => {
  for (const s of made) await clearSandbox(s).catch(() => undefined);
  await closeDeps();
  await closeQueue();
  await closeDb();
});

describe("each sample lands as its kind", () => {
  it.each([
    ["D01", "hot", "done"], ["D04", "hot", "done"], ["D05", "hot", "done"],
    ["D06", "hot", "done"], ["D07", "cold", "skipped"], ["D02", "hot", "done"],
  ])("%s: a %s card, Slack step %s, three follow-ups", async (id, tier, slack) => {
    const { cookie } = await send(id);
    const st = await state(cookie);
    expect(st.contacts).toHaveLength(1);
    const c = st.contacts[0]!;
    expect(c.messages[0]!.lead!.tier).toBe(tier);
    expect(notify(c)).toBe(slack); // only hot leads alert Slack
    expect(c.followups.map((f) => f.n)).toEqual([1, 2, 3]);
    expect(c.messages[0]!.lead!.merged).toBe(false); // alone on a board, even "the same person again" is new
  });

  it("D03: spam is filtered, makes no contact and no follow-ups", async () => {
    const { cookie } = await send("D03");
    const st = await state(cookie);
    expect([st.contacts.length, st.filtered.length]).toEqual([0, 1]);
  });
});

describe("sending again", () => {
  it("a double submit (same submission) is one message", async () => {
    const id = crypto.randomUUID();
    const first = await send("D01", undefined, id);
    const again = await send("D01", first.cookie, id);
    expect(again.out.result!.status).toBe("duplicate");
    const st = await state(first.cookie);
    expect(st.contacts[0]!.messages).toHaveLength(1);
  });

  it("the same sample twice (new submission) merges into one card, starts no new follow-ups, and counts as a reply", async () => {
    const { cookie } = await send("D01");
    await send("D01", cookie);
    let st = await state(cookie);
    expect(st.contacts).toHaveLength(1);
    const c = st.contacts[0]!;
    expect(c.messages.map((m) => m.lead!.merged)).toEqual([false, true]);
    expect(c.followups).toHaveLength(3);
    expect(c.repliedAt).not.toBeNull();
    await skip(cookie); await skip(cookie, { to: "next", contactId: c.id }); await skip(cookie);
    st = await state(cookie);
    expect(days(st.contacts[0]!)).toEqual(["sent", "stopped", "stopped"]); // day 0 goes (it's the first contact); the rest stop
  });
});

describe("skip and reply", () => {
  it("reply before day 5: the rest is cancelled", async () => {
    const { cookie } = await send("D01");
    await skip(cookie);
    const c = (await state(cookie)).contacts[0]!;
    expect(await reply(cookie, c.id)).toBe(200);
    await skip(cookie); await skip(cookie);
    expect(days((await state(cookie)).contacts[0]!)).toEqual(["sent", "sent", "stopped"]);
  });

  it("sends and replies are stamped on the board's clock, so after a skip they don't read as days ago", async () => {
    const { cookie } = await send("D01");
    await skip(cookie);
    await reply(cookie, (await state(cookie)).contacts[0]!.id);
    const st = (await state(cookie)) as State & { now: string };
    const c = st.contacts[0]! as Contact & { followups: { sentAt: string | null }[] };
    const age = (iso: string | null) => (Date.parse(st.now) - Date.parse(iso!)) / 1000;
    expect(st.offsetMs).toBe(2 * st.unitSeconds * 1000);
    expect(age(c.repliedAt)).toBeLessThan(60);
    expect(age(c.followups[1]!.sentAt)).toBeLessThan(60);
  });

  it("reply after day 5: everything had gone out, nothing to stop", async () => {
    const { cookie } = await send("D01");
    await skip(cookie);
    const c = (await state(cookie)).contacts[0]!;
    await skip(cookie, { to: "next", contactId: c.id });
    expect(days((await state(cookie)).contacts[0]!)).toEqual(["sent", "sent", "sent"]);
    expect(await reply(cookie, c.id)).toBe(200);
    await skip(cookie);
    expect(days((await state(cookie)).contacts[0]!)).toEqual(["sent", "sent", "sent"]);
  });

  it("skip with nothing scheduled answers 200 and changes no lead", async () => {
    const { cookie } = await send("D03");
    expect((await skip(cookie)).status).toBe(200);
    expect((await skip(cookie, { to: "next" })).status).toBe(200);
    expect((await skip(cookie, { to: "next", contactId: "not-a-uuid" })).status).toBe(200);
    const st = await state(cookie);
    expect([st.contacts.length, st.filtered.length]).toEqual([0, 1]);
  });

  it("skip to the next follow-up goes to the lead the button names, not another lead's earlier one", async () => {
    const { cookie } = await send("D01");
    await skip(cookie, { to: "next" }); // day 0 of Demo user 1 goes
    await skip(cookie); // two days on: day 2 goes
    await send("D06", cookie); // a newer lead, whose day 0 is due right now
    const st = await state(cookie);
    const older = st.contacts.find((c) => c.name === "Demo user 1")!;
    const newer = st.contacts.find((c) => c.name !== "Demo user 1")!;
    expect(days(older)).toEqual(["sent", "sent", "scheduled"]);
    // Without the contact, "next" would be the newer lead's day 0 (due now) and the older lead's day 5 would stay put.
    await skip(cookie, { to: "next", contactId: older.id });
    const after = await state(cookie);
    expect(days(after.contacts.find((c) => c.id === older.id)!)).toEqual(["sent", "sent", "sent"]);
  });

  it("with only spam on the board there is no one to reply as", async () => {
    const { cookie } = await send("D03");
    expect(await reply(cookie, crypto.randomUUID())).toBe(404);
  });
});

describe("Start over", () => {
  it("from a busy board: empty, clock back at 0, and the next run starts like the first", async () => {
    let { cookie } = await send("D01");
    await skip(cookie); await send("D03", cookie); await send("D02", cookie);
    const r = await reset(cookie);
    expect(r.status).toBe(200);
    const st = await state(r.cookie);
    expect([st.contacts.length, st.filtered.length, st.pending.length, st.offsetMs]).toEqual([0, 0, 0, 0]);
    cookie = (await send("D01", r.cookie)).cookie;
    expect(cookie).toBe(r.cookie);
    expect(days((await state(cookie)).contacts[0]!)).toEqual(["scheduled", "scheduled", "scheduled"]);
  });

  it("a stale tab (the old cookie) sees no board and can't reply onto the new one", async () => {
    const old = (await send("D01")).cookie;
    const fresh = (await reset(old)).cookie;
    await send("D01", fresh);
    const newContact = (await state(fresh)).contacts[0]!;
    expect((await state(old)).contacts).toEqual([]);
    expect(await reply(old, newContact.id)).toBe(404);
    expect((await state(fresh)).contacts[0]!.messages).toHaveLength(1);
  });

  it("while a lead is waiting in the queue: its job finds nothing and ends, no rows are left behind", async () => {
    const s = byId.get("D01")!;
    const r = await demoSendPost(post("send", { submissionId: crypto.randomUUID(), channel: s.message.channel, presetId: "D01" }));
    const cookie = cookieOf(r)!;
    const { result } = (await r.json()) as { result: { messageId: string } };
    const fresh = (await reset(cookie)).cookie;
    expect((await runLead(result.messageId)).outcome).toBe("missing");
    await expectNoRows(cookie);
    expect((await state(fresh)).contacts).toEqual([]);
  });

  it("while the AI is reading: the run stops, a retry ends as missing, no rows are left behind", async () => {
    let release!: () => void;
    let started!: () => void;
    const reading = new Promise<void>((ok) => { started = ok; });
    setDeps({ llm: { async extract(m: InboundMessage) { started(); await new Promise<void>((ok) => { release = ok; }); return fixedLlm.extract(m); } } });
    const s = byId.get("D01")!;
    const r = await demoSendPost(post("send", { submissionId: crypto.randomUUID(), channel: s.message.channel, presetId: "D01" }));
    const cookie = cookieOf(r)!;
    const { result } = (await r.json()) as { result: { messageId: string } };
    const run = runLead(result.messageId).then((x) => ({ ok: x }), (e: unknown) => ({ err: String(e) }));
    await reading;
    const fresh = (await reset(cookie)).cookie;
    release();
    const first = await run;
    expect("ok" in first ? first.ok.outcome : "threw").not.toBe("processed"); // it can't finish onto a cleared board
    expect((await runLead(result.messageId)).outcome).toBe("missing"); // what a retry of the job sees
    await expectNoRows(cookie);
    expect((await state(fresh)).contacts).toEqual([]);
  });

  it("the orphan sweep leaves a live board's rows alone", async () => {
    const { cookie } = await send("D01");
    const before = await db().outbox.count({ where: { sandboxId: cookie } });
    expect(before).toBeGreaterThan(0);
    await sweepOrphans({ olderThanMs: 0, now: new Date(Date.now() + 1000) });
    expect(await db().outbox.count({ where: { sandboxId: cookie } })).toBe(before);
    expect((await state(cookie)).contacts).toHaveLength(1);
  });

  it("a deadlock against the worker's writes is retried, not answered with a 500", async () => {
    const { cookie } = await send("D01");
    const tx = db().$transaction.bind(db());
    let calls = 0;
    const spy = vi.spyOn(db(), "$transaction").mockImplementation(((arg: never) => {
      if (++calls === 1) return Promise.reject(new Prisma.PrismaClientKnownRequestError("Transaction failed due to a write conflict or a deadlock", { code: "P2034", clientVersion: "test" }));
      return tx(arg);
    }) as never);
    try {
      const r = await demoResetPost(post("reset", {}, cookie));
      cookieOf(r);
      expect(r.status).toBe(200);
      expect(calls).toBeGreaterThanOrEqual(2);
    } finally { spy.mockRestore(); }
    await expectNoRows(cookie);
  });

  it("racing the worker's writes at every point of a run, it always answers 200 and leaves no rows", async () => {
    // CI caught a reset that met the worker's writes on the same rows: Postgres ended it as a deadlock, and the page got
    // a 500. Fire the reset at a spread of moments into the run so it lands on different steps.
    for (let round = 0; round < 25; round++) {
      const s = byId.get(round % 2 ? "D01" : "D04")!;
      const r = await demoSendPost(post("send", { submissionId: crypto.randomUUID(), channel: s.message.channel, presetId: s.id }));
      const cookie = cookieOf(r)!;
      const { result } = (await r.json()) as { result: { messageId: string } };
      const run = runLead(result.messageId).catch(() => undefined);
      await new Promise((ok) => setTimeout(ok, round * 2));
      const res = await demoResetPost(post("reset", {}, cookie));
      cookieOf(res);
      await run;
      expect(res.status, `round ${round}`).toBe(200);
      // A run that was past its last check can still queue one outbox row just after the clear; the nightly sweep
      // removes rows whose board is gone.
      await sweepOrphans({ olderThanMs: 0, now: new Date(Date.now() + 1000) });
      await expectNoRows(cookie);
    }
  });
});

/** Nothing of a cleared board is left: messages, leads, contacts, follow-ups, outbox, CRM copy. */
async function expectNoRows(sandboxId: string) {
  const counts = await Promise.all([
    db().inboundMessage.count({ where: { sandboxId } }), db().contact.count({ where: { sandboxId } }),
    db().followup.count({ where: { sandboxId } }), db().outbox.count({ where: { sandboxId } }), db().crmMirror.count({ where: { sandboxId } }),
    db().lead.count({ where: { sandboxId } }),
  ]);
  expect(counts).toEqual([0, 0, 0, 0, 0, 0]);
}

describe("the full script, three times in a row", () => {
  it("gives the same board each round, and Start over always returns to empty", async () => {
    const snapshots: unknown[] = [];
    let cookie = (await send("D07")).cookie; // a first board, then three rounds on it
    for (let round = 0; round < 3; round++) {
      cookie = (await reset(cookie)).cookie;
      const empty = await state(cookie);
      expect([empty.contacts.length, empty.filtered.length, empty.offsetMs]).toEqual([0, 0, 0]);
      await send("D01", cookie);
      await skip(cookie);
      const c = (await state(cookie)).contacts[0]!;
      await skip(cookie, { to: "next", contactId: c.id });
      await reply(cookie, c.id);
      await send("D02", cookie);
      await send("D03", cookie);
      await send("D06", cookie);
      const st = await state(cookie);
      snapshots.push({
        offsetDays: Math.round(st.offsetMs / (st.unitSeconds * 1000)), filtered: st.filtered.length,
        contacts: st.contacts.map((x) => ({ name: x.name, replied: !!x.repliedAt, days: days(x), msgs: x.messages.map((m) => [m.lead?.tier, m.lead?.merged]) }))
          .sort((a, b) => String(a.name).localeCompare(String(b.name))),
      });
    }
    expect(snapshots[1]).toEqual(snapshots[0]);
    expect(snapshots[2]).toEqual(snapshots[0]);
  });
});

describe("random orders of actions", () => {
  const SEQS = Number(process.env.DEMO_FLOW_SEQS ?? 40), STEPS = 8;
  const SPAM_NAME = byId.get("D03")!.message.from.name;
  const mulberry32 = (a: number) => () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const IDS = SAMPLES.map((s) => s.id);

  it(`${SEQS} sequences of ${STEPS} steps keep the board's rules after every step`, async () => {
    for (let seed = 1; seed <= SEQS; seed++) {
      const rnd = mulberry32(seed);
      const pick = <T,>(xs: T[]) => xs[Math.floor(rnd() * xs.length)]!;
      const startMode = pick(["auto", "approval"] as const);
      let cookie = (await send("D01", undefined, undefined, startMode)).cookie;
      const log: string[] = [`send D01 (${startMode})`];
      const held = new Set<string>(); // follow-ups seen waiting for approval and not approved since
      const prev = new Map<string, Followup["state"]>(); // contactId:n → last state seen
      const openAtReply = new Map<string, Set<number>>(); // contactId → follow-ups still scheduled when they replied
      const fail = (why: string) => { throw new Error(`seed ${seed}: ${why}\n  steps: ${log.join(" → ")}`); };
      for (let i = 0; i < STEPS; i++) {
        const before = await state(cookie);
        const action = pick(["send", "send", "skip", "next", "reply", "reset", "approve", "approve", "edit", "reject", "mode"] as const);
        const waiting = before.contacts.flatMap((c) => c.followups).filter((f) => f.state === "scheduled");
        let status = 200;
        if (action === "send") { const id = pick(IDS); log.push(`send ${id}`); const r = await send(id, cookie); status = r.status; cookie = r.cookie; }
        if (action === "skip") { log.push("skip"); status = (await skip(cookie)).status; }
        if (action === "next") { const c = before.contacts.length ? pick(before.contacts) : null; log.push(`next ${c?.name ?? "-"}`); status = (await skip(cookie, { to: "next", ...(c && { contactId: c.id }) })).status; }
        if (action === "reply") {
          const c = before.contacts.length ? pick(before.contacts) : null;
          log.push(`reply ${c?.name ?? "nobody"}`);
          status = await reply(cookie, c?.id ?? crypto.randomUUID());
          if (!c && status !== 404) fail(`reply with nobody answered ${status}`);
        }
        if (action === "reset") {
          const mode = pick(["auto", "approval"] as const);
          log.push(`reset (${mode})`); const r = await reset(cookie, mode); status = r.status; cookie = r.cookie; prev.clear(); openAtReply.clear(); held.clear();
        }
        if (action === "approve" || action === "edit" || action === "reject") {
          const f = waiting.length ? pick(waiting) : null;
          log.push(`${action} ${f ? `day-${f.n}` : "-"}`);
          if (f) {
            const r = await decide(cookie, { id: f.id, action, ...(action !== "reject" && { text: `Edited ${seed}-${i}` }) });
            status = r.status;
            if (action === "approve" && status === 200) held.delete(f.id);
          }
        }
        if (action === "mode") {
          const to = before.rules.sendMode === "auto" ? "approval" : "auto";
          log.push(`mode ${to}`); status = (await setMode(cookie, to)).status;
          if (to === "auto") held.clear(); // switching to Auto-send approves what was waiting
        }
        if (status >= 500) fail(`${action} answered ${status}`);

        const st = await state(cookie);
        if (action === "reset" && (st.contacts.length || st.filtered.length || st.offsetMs !== 0)) fail("reset left something behind");
        const names = st.contacts.map((c) => c.name);
        if (new Set(names).size !== names.length) fail(`two cards for one person: ${names.join(", ")}`);
        if (SPAM_NAME && names.includes(SPAM_NAME)) fail("spam made a contact");
        for (const c of st.contacts) {
          if (c.repliedAt && !openAtReply.has(c.id)) {
            const was = before.contacts.find((x) => x.id === c.id);
            // day 0 is the instant acknowledgement, never stopped by design: only later days must not go out after a reply
            openAtReply.set(c.id, new Set((was ?? c).followups.filter((f) => f.state === "scheduled" && f.n > 1).map((f) => f.n)));
          }
          for (const f of c.followups) {
            const key = `${c.id}:${f.n}`, last = prev.get(key);
            if (last && last !== "scheduled" && last !== f.state) fail(`follow-up ${key} went ${last} → ${f.state}`);
            if (f.state === "sent" && openAtReply.get(c.id)?.has(f.n)) fail(`follow-up ${key} was sent after the reply`);
            if (f.state === "sent" && held.has(f.id)) fail(`follow-up ${key} was sent without being approved`);
            if (f.state === "sent" && f.approval !== "approved") fail(`follow-up ${key} is sent but ${f.approval}`);
            if (f.approval === "rejected" && f.state !== "stopped") fail(`follow-up ${key} is rejected but ${f.state}`);
            if (f.state === "scheduled" && f.approval === "pending") held.add(f.id);
            prev.set(key, f.state);
          }
        }
      }
    }
  }, 600_000);
});

describe("approval (a demo board starts on Require approval)", () => {
  const due = (st: State, n: number, c = 0) => st.contacts[c]!.followups.find((f) => f.n === n)!;

  it("a new board is on Require approval; nothing goes out until it is approved, even when due", async () => {
    const { cookie } = await send("D01", undefined, undefined, "approval");
    const st = await state(cookie);
    expect(st.rules.sendMode).toBe("approval");
    expect(st.contacts[0]!.followups.map((f) => f.approval)).toEqual(["pending", "pending", "pending"]);
    await skip(cookie); // day 0 and day 2 are due now
    expect(days((await state(cookie)).contacts[0]!)).toEqual(["scheduled", "scheduled", "scheduled"]);
  });

  it("approving a due follow-up sends it at once; one not yet due waits for its day", async () => {
    const { cookie } = await send("D01", undefined, undefined, "approval");
    let st = await state(cookie);
    expect((await decide(cookie, { id: due(st, 1).id, action: "approve" })).status).toBe(200);
    expect((await decide(cookie, { id: due(st, 2).id, action: "approve" })).status).toBe(200);
    st = await state(cookie);
    expect(days(st.contacts[0]!)).toEqual(["sent", "scheduled", "scheduled"]);
    await skip(cookie);
    expect(days((await state(cookie)).contacts[0]!)).toEqual(["sent", "sent", "scheduled"]); // day 5 still waits for approval
  });

  it("edit and approve sends the edited text and keeps the draft", async () => {
    const { cookie } = await send("D01", undefined, undefined, "approval");
    const f = due(await state(cookie), 1);
    await decide(cookie, { id: f.id, action: "approve", text: "Hi! Thanks, we'll call you today. – Demo Studio" });
    const after = due(await state(cookie), 1);
    expect([after.state, after.text, after.originalText]).toEqual(["sent", "Hi! Thanks, we'll call you today. – Demo Studio", f.text]);
  });

  it("reject stops a follow-up for good", async () => {
    const { cookie } = await send("D01", undefined, undefined, "approval");
    const f = due(await state(cookie), 2);
    expect((await decide(cookie, { id: f.id, action: "reject" })).status).toBe(200);
    const after = due(await state(cookie), 2);
    expect([after.state, after.approval, after.stoppedReason]).toEqual(["stopped", "rejected", "rejected by you"]);
    expect((await decide(cookie, { id: f.id, action: "approve" })).status).toBe(404); // too late to approve
  });

  it("a reply cancels later follow-ups whether they were approved or still waiting", async () => {
    const { cookie } = await send("D01", undefined, undefined, "approval");
    let st = await state(cookie);
    await decide(cookie, { id: due(st, 1).id, action: "approve" });
    await decide(cookie, { id: due(st, 2).id, action: "approve" }); // approved, not due yet
    await reply(cookie, st.contacts[0]!.id);
    await skip(cookie, { to: "next" });
    await skip(cookie);
    await skip(cookie);
    st = await state(cookie);
    expect(st.contacts[0]!.followups.map((f) => [f.state, f.stoppedReason])).toEqual([["sent", null], ["stopped", "lead replied"], ["stopped", "lead replied"]]);
  });

  it("another board's follow-up can't be approved, and a malformed request is refused", async () => {
    const a = await send("D01", undefined, undefined, "approval");
    const b = await send("D04", undefined, undefined, "approval");
    const theirs = due(await state(a.cookie), 1);
    expect((await decide(b.cookie, { id: theirs.id, action: "approve" })).status).toBe(404);
    expect(due(await state(a.cookie), 1).approval).toBe("pending");
    expect((await decide(b.cookie, { id: "not-a-uuid", action: "approve" })).status).toBe(400);
    expect((await decide(b.cookie, { id: theirs.id, action: "approve", text: "x".repeat(601) })).status).toBe(400);
  });

  it("approving twice at once sends once", async () => {
    const { cookie } = await send("D01", undefined, undefined, "approval");
    const f = due(await state(cookie), 1);
    await Promise.all([decide(cookie, { id: f.id, action: "approve" }), decide(cookie, { id: f.id, action: "approve" })]);
    expect(await db().outbox.count({ where: { idempotencyKey: `followup:${f.id}` } })).toBe(1);
    expect(due(await state(cookie), 1).state).toBe("sent");
  });

  it("Auto-send: follow-ups are approved as drafted, and Edit changes a text before it goes", async () => {
    const { cookie } = await send("D01"); // Auto-send
    const st = await state(cookie);
    expect(st.contacts[0]!.followups.map((f) => f.approval)).toEqual(["approved", "approved", "approved"]);
    const f = due(st, 3);
    await decide(cookie, { id: f.id, action: "edit", text: "One last note from us. – Demo Studio" });
    const after = due(await state(cookie), 3);
    expect([after.approval, after.text, after.originalText]).toEqual(["approved", "One last note from us. – Demo Studio", f.text]);
  });

  it("switching to Auto-send approves what was waiting and sends what is due; switching back only holds new drafts", async () => {
    const { cookie } = await send("D01", undefined, undefined, "approval");
    await skip(cookie); // day 0 and day 2 due, both waiting
    expect(((await (await setMode(cookie, "auto")).json()) as { released: number }).released).toBe(2);
    expect(days((await state(cookie)).contacts[0]!)).toEqual(["sent", "sent", "scheduled"]);
    await setMode(cookie, "approval");
    await send("D04", cookie);
    const st = await state(cookie);
    const by = (name: string) => st.contacts.find((c) => c.name === name)!.followups.map((f) => f.approval);
    expect(by("Demo user 1")).toEqual(["approved", "approved", "approved"]);
    expect(by(byId.get("D04")!.message.from.name!)).toEqual(["pending", "pending", "pending"]);
  });
});

describe("rules", () => {
  const save = async (cookie: string, body: object) => demoRulesPost(post("rules", body, cookie));

  it("a board's own rules stick, saving the defaults back counts as default, and Start over resets them", async () => {
    const { cookie } = await send("D07", undefined, undefined, "approval");
    let st = await state(cookie);
    expect([st.rules.scoringDefault, st.rules.writingDefault, st.rules.sendMode]).toEqual([true, true, "approval"]);
    const mine = [...st.rules.scoring, "Lowers the score: anything outside Europe."];
    expect((await save(cookie, { scoring: mine, sendMode: "auto" })).status).toBe(200);
    st = await state(cookie);
    expect([st.rules.scoring, st.rules.scoringDefault, st.rules.sendMode]).toEqual([mine, false, "auto"]);
    await save(cookie, { scoring: mine.slice(0, -1) });
    expect((await state(cookie)).rules.scoringDefault).toBe(true);
    await save(cookie, { writing: ["Always mention the budget."] });
    const fresh = (await reset(cookie, "approval")).cookie;
    st = await state(fresh);
    expect([st.rules.scoringDefault, st.rules.writingDefault, st.rules.sendMode]).toEqual([true, true, "approval"]);
  });

  it("refuses empty, too many and too long rules", async () => {
    const { cookie } = await send("D07");
    expect((await save(cookie, { scoring: [] })).status).toBe(400);
    expect((await save(cookie, { scoring: ["  "] })).status).toBe(400);
    expect((await save(cookie, { scoring: Array.from({ length: 16 }, (_, i) => `Rule ${i}`) })).status).toBe(400);
    expect((await save(cookie, { writing: ["x".repeat(201)] })).status).toBe(400);
    expect((await save(cookie, { sendMode: "sometimes" })).status).toBe(400);
  });

  it("the model gets the board's rules, marked as its own so a recording isn't replayed", async () => {
    const seen: { custom?: boolean; scoring: string; writing: string }[] = [];
    setDeps({ llm: { async extract(m: InboundMessage, rules) { seen.push(rules); return fixedLlm.extract(m); } } });
    const { cookie } = await send("D07");
    expect(seen.at(-1)!.custom).toBe(false);
    await save(cookie, { writing: ["Always mention the budget."] });
    // In this setup (AI_MODE=mock) a sample under the board's own rules is refused with the reason: it needs the live AI.
    const r = await send("D06", cookie);
    expect(r.status).toBe(403);
    expect((r.out as { error?: string }).error).toMatch(/own rules need the live AI/);
    const { promptRulesFor, defaultTenant } = await import("../src");
    const rules = await promptRulesFor(await defaultTenant(), cookie);
    // Its own writing rules only stop the recorded replies; its own scoring rules stop the recorded reading.
    expect(rules).toMatchObject({ custom: false, customWriting: true, writing: "- Always mention the budget." });
    await save(cookie, { writing: null, scoring: ["The business: a florist.", "Raises the score: roses."] });
    expect(await promptRulesFor(await defaultTenant(), cookie)).toMatchObject({ custom: true, customWriting: true }); // the writer is told the business too
  });
});
