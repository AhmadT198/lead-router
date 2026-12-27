// One lead, start to finish: extract -> dedupe -> crm -> notify -> schedule -> sheet.
// Each step is recorded in LeadStep. A retried job skips the steps already done, and every step is safe to run
// twice (the database decides duplicates, side effects go through the outbox), so a worker can die anywhere.
// Same behavior as the n8n edition; the shared suite checks both by their side effects.
import {
  FOLLOWUP_DAYS, NO_DRAFTS, checkReading, companyDomain, decideMatch, factsOf, followupText, identityOf, leadId as leadIdOf, dedupeLockKey, newContactKey, tierOf, unreadReading,
  type ContactLike, type CrmContactInput, type CrmDealInput, type Identity, type InboundMessage, type LeadExtraction, type Review, type SheetRow,
} from "@lr/core";
import { Prisma, db } from "@lr/db";
import { offsetMs } from "./clock";
import { config } from "./config";
import { getDeps, outbound } from "./deps";
import { sendFollowup } from "./followups";
import { promptRulesFor, sendModeFor } from "./rules";
import { sendOnce } from "./outbox";
import { queue } from "./queue";
import { contextFrom, currentTraceparent, metrics, withSpan } from "./telemetry";
import { tenantById, type TenantInfo } from "./tenant";

type StepName = "extract" | "dedupe" | "crm" | "notify" | "schedule" | "sheet";
/** What Lead.extracted holds: the checked reading, and what a person should look at. */
type Reading = LeadExtraction & { review?: Review[] };
const notes = (x: Reading) => (x.review ?? []).filter((r) => r.kind !== "released").map((r) => r.note).join(" ");
type MessageRow = NonNullable<Awaited<ReturnType<typeof loadMessage>>>;
type LeadRow = Prisma.LeadGetPayload<{ include: { contact: true } }>;

export type RunResult = { messageId: string; outcome: "processed" | "already-done" | "missing"; leadId?: string; tier?: string };

const loadMessage = (id: string) => db().inboundMessage.findUnique({ where: { id } });

/** Runs a step unless it already finished. `fn` returns "skipped" or a detail object for the timeline. */
async function step(leadId: string, name: StepName, fn: () => Promise<object | "skipped">) {
  const s = await db().leadStep.findUnique({ where: { leadId_step: { leadId, step: name } } });
  if (s && (s.state === "done" || s.state === "skipped")) { metrics.steps.inc({ step: name, result: "already-done" }); return; }
  return withSpan(`step ${name}`, { "lr.lead_id": leadId, "lr.step": name }, () => runStep(leadId, name, fn));
}
async function runStep(leadId: string, name: StepName, fn: () => Promise<object | "skipped">) {
  await db().leadStep.upsert({
    where: { leadId_step: { leadId, step: name } },
    create: { leadId, step: name, state: "running", attempts: 1, startedAt: new Date() },
    update: { state: "running", attempts: { increment: 1 }, startedAt: new Date() },
  });
  try {
    const r = await fn();
    await db().leadStep.update({
      where: { leadId_step: { leadId, step: name } },
      data: r === "skipped" ? { state: "skipped", doneAt: new Date() } : { state: "done", doneAt: new Date(), detail: r as Prisma.InputJsonValue },
    });
    metrics.steps.inc({ step: name, result: r === "skipped" ? "skipped" : "done" });
  } catch (e) {
    await db().leadStep.update({ where: { leadId_step: { leadId, step: name } }, data: { state: "failed", detail: { error: String((e as Error).message ?? e).slice(0, 500) } } }).catch(() => undefined);
    metrics.steps.inc({ step: name, result: "failed" });
    throw e;
  }
}

export function toInbound(m: MessageRow): InboundMessage {
  return {
    channel: m.channel, externalId: m.externalId, body: m.body, receivedAt: m.receivedAt.toISOString(),
    from: { name: m.fromName ?? undefined, email: m.fromEmail ?? undefined, phone: m.fromPhone ?? undefined },
  };
}

/** `withoutAi`: the AI never answered, on any retry. The lead goes on unread, marked for a person (see jobs.ts). */
export async function runLead(messageId: string, o: { withoutAi?: boolean } = {}): Promise<RunResult> {
  const msg = await loadMessage(messageId);
  if (!msg) return { messageId, outcome: "missing" };
  if (msg.status === "done") return { messageId, outcome: "already-done" };
  // Continue the trace the webhook started (stored on the row), whichever queue brought the job here.
  return withSpan("process lead", { "lr.message_id": messageId, "lr.channel": msg.channel }, () => processMessage(msg, !!o.withoutAi), { parent: contextFrom(msg.traceparent) });
}

async function processMessage(msg: MessageRow, withoutAi: boolean): Promise<RunResult> {
  const messageId = msg.id;
  const tenant = await tenantById(msg.tenantId);
  if (!tenant) throw new Error(`tenant ${msg.tenantId} not found`);
  await db().inboundMessage.update({ where: { id: messageId }, data: { status: "processing" } });
  const lead = await db().lead.upsert({ where: { messageId }, create: { messageId, tenantId: msg.tenantId, sandboxId: msg.sandboxId }, update: {} });
  const id = lead.id;
  const wire = toInbound(msg);

  await step(id, "extract", async () => {
    const ai = withoutAi ? null : await getDeps().llm.extract(wire, await promptRulesFor(tenant, msg.sandboxId));
    const { model, liveMs, usage } = ai ?? { model: "none" };
    // Nothing acts on the AI's answer as it came: it is checked against the message first (core/safety.ts).
    const { reading: value, review } = ai ? checkReading(wire, ai.value) : unreadReading(wire);
    const tier = tierOf(value);
    if (ai) metrics.llmCalls.inc({ model });
    for (const r of review) metrics.reviews.inc({ kind: r.kind });
    metrics.llmCost.inc(0); // the free tiers and the mock cost nothing; the counter is here so paid models can add to it
    await db().lead.update({ where: { id }, data: { extracted: { ...value, review } as object, score: value.score, tier, reason: value.reason, suggestedReply: value.suggestedReply ?? null, model } });
    // liveMs: a replayed answer arrives at once, so the board shows how long the model took when it was recorded.
    return { model, score: value.score, tier, ...(liveMs != null && { liveMs }), ...(usage?.inputTokens != null && { usage }),
      ...(review.length && { review: review.map((r) => r.kind), aiSaid: ai && { isSpam: ai.value.isSpam, email: ai.value.email, phone: ai.value.phone, name: ai.value.name, company: ai.value.company } }) };
  });

  const loaded = async () => db().lead.findUniqueOrThrow({ where: { id }, include: { contact: true } });
  let l = await loaded();
  const x = l.extracted as unknown as Reading;
  const who = identityOf(wire, x, tenant.defaultRegion as Parameters<typeof identityOf>[2]);
  const spam = l.tier === "spam";

  await step(id, "dedupe", async () => (spam ? "skipped" : dedupe(l, msg, tenant, who)));
  l = await loaded();
  await step(id, "crm", async () => (spam ? "skipped" : crm(l, msg, who, x)));
  await step(id, "notify", async () => (spam || (l.tier !== "hot" && !notes(x)) ? "skipped" : notify(l, msg, who, x)));
  await step(id, "schedule", async () => (spam || l.merged ? "skipped" : schedule(l, msg, tenant, who, x)));
  await step(id, "sheet", async () => sheet(l, msg, x));

  await db().$transaction([
    db().lead.update({ where: { id }, data: { completedAt: new Date() } }),
    db().inboundMessage.update({ where: { id: messageId }, data: { status: "done" } }),
  ]);
  // A lead a person released waited for that person: its time says nothing about the system.
  if (!x.review?.some((r) => r.kind === "released")) metrics.leadE2e.observe({ tier: l.tier ?? "unknown" }, (Date.now() - msg.createdAt.getTime()) / 1000);
  return { messageId, outcome: "processed", leadId: id, tier: l.tier ?? undefined };
}

// ---------- "Not spam": a person overrules the filter ----------
/**
 * Puts a filtered message back on the route: the skipped steps run, so the person gets a contact, a HubSpot record
 * and follow-ups (written now, and held for approval). Only the first of two clicks counts.
 * The sheet row, already written, keeps its first label. Returns null when there is no such filtered lead here.
 */
export async function releaseSpam(sandboxId: string, id: string): Promise<{ messageId: string } | null> {
  const l = await db().lead.findFirst({ where: { id, sandboxId, tier: "spam", completedAt: { not: null } }, include: { message: true } });
  if (!l) return null;
  const { reading, review } = checkReading(toInbound(l.message), { ...(l.extracted as unknown as LeadExtraction), ...NO_DRAFTS, isSpam: false });
  const released: Review = { kind: "released", note: "Filtered as spam at first; a person marked it as not spam." };
  const won = await db().$transaction(async (tx) => {
    const r = await tx.lead.updateMany({
      where: { id, sandboxId, tier: "spam", completedAt: { not: null } },
      data: { tier: tierOf(reading), extracted: { ...reading, review: [released, ...review] } as object, completedAt: null },
    });
    if (!r.count) return false;
    await tx.leadStep.updateMany({ where: { leadId: id, state: "skipped" }, data: { state: "pending", attempts: 0, startedAt: null, doneAt: null } });
    await tx.inboundMessage.update({ where: { id: l.messageId }, data: { status: "queued" } });
    return true;
  });
  if (!won) return null;
  metrics.reviews.inc({ kind: "released" });
  // If this enqueue is lost, the sweeper finds the message still "queued" and sends it again.
  await queue().enqueue("process-lead", { messageId: l.messageId }, { dedupeId: l.messageId, redelivery: true });
  return { messageId: l.messageId };
}

// ---------- dedupe: find or create the contact, under the tenant's dedupe lock (see dedupeLockKey) ----------
// Exact email or phone matches always come first (there are at most two: the unique indexes), then the closest
// names. Without the ORDER BY, more than 50 look-alike names could push the same-phone contact out of the list,
// and creating a "new" contact would then hit the unique index on every retry (found by the load test).
async function candidates(tenantId: string, sandboxId: string, who: Identity): Promise<ContactLike[]> {
  return db().$queryRaw<ContactLike[]>`
    SELECT id::text, "emailNorm", "phoneE164", "nameNorm", "companyNorm" FROM "Contact"
    WHERE "tenantId" = ${tenantId}::uuid AND "sandboxId" = ${sandboxId}
      AND ("emailNorm" = ${who.email} OR "phoneE164" = ${who.phone} OR "nameNorm" % ${who.name ?? ""}
           OR "companyNorm" = ${who.company} OR split_part("emailNorm", '@', 2) = ${companyDomain(who.email)})
    ORDER BY (coalesce("emailNorm" = ${who.email}, false) OR coalesce("phoneE164" = ${who.phone}, false)) DESC,
             similarity(coalesce("nameNorm", ''), ${who.name ?? ""}) DESC
    LIMIT 50`;
}

async function dedupe(l: LeadRow, msg: MessageRow, tenant: TenantInfo, who: Identity) {
  if (l.contactId) return { contactId: l.contactId, merged: l.merged, mergedBy: l.mergedBy }; // done before a crash
  const release = await getDeps().lock.acquire([dedupeLockKey(tenant.id, msg.sandboxId)], { ttlMs: 10_000, waitMs: 30_000 });
  try {
    const match = decideMatch(who, await candidates(msg.tenantId, msg.sandboxId, who));
    const now = new Date(Date.now() + (await offsetMs(msg.sandboxId))); // the board's clock, like the due dates
    // One transaction: the contact and the lead's link to it land together, so a retry never re-counts this
    // message as a "reply" from a contact it created itself.
    const linked = await db().$transaction(async (tx) => {
      let contactId: string;
      if (match) {
        const c = await tx.contact.findUniqueOrThrow({ where: { id: match.contactId } });
        // Fill empty fields only: a later message never blanks what we already know. A later message is a reply.
        await tx.contact.update({
          where: { id: c.id },
          data: {
            emailNorm: c.emailNorm ?? who.email, phoneE164: c.phoneE164 ?? who.phone, nameNorm: c.nameNorm ?? who.name, companyNorm: c.companyNorm ?? who.company,
            name: c.name ?? who.displayName, company: c.company ?? who.displayCompany, lastInboundAt: now, repliedAt: now,
          },
        });
        contactId = c.id;
      } else {
        const c = await tx.contact.create({
          data: {
            tenantId: msg.tenantId, sandboxId: msg.sandboxId, key: newContactKey(who), emailNorm: who.email, phoneE164: who.phone,
            nameNorm: who.name, companyNorm: who.company, name: who.displayName, company: who.displayCompany, lastInboundAt: now,
          },
        });
        contactId = c.id;
      }
      await tx.lead.update({ where: { id: l.id }, data: { contactId, merged: !!match, mergedBy: match?.by ?? null } });
      return { contactId, merged: !!match, mergedBy: match?.by ?? null, ...(match?.score ? { similarity: match.score } : {}) };
    });
    if (match) metrics.duplicates.inc({ kind: `merged-${match.by}` }); // counted after commit, so a rolled-back try isn't
    return linked;
  } finally {
    await release();
  }
}

// ---------- crm: one contact and its one open deal, keyed so a repeat is an update ----------
export function crmContact(c: NonNullable<LeadRow["contact"]>): CrmContactInput {
  return {
    key: c.key, email: c.emailNorm, phone: c.phoneE164, name: c.name, company: c.company, nameNorm: c.nameNorm, companyNorm: c.companyNorm,
    domain: companyDomain(c.emailNorm), lastInboundAt: c.lastInboundAt.toISOString(), repliedAt: c.repliedAt?.toISOString() ?? null,
  };
}
export function crmDeal(dealKey: string, isNew: boolean, contactKey: string, who: Identity, x: Reading, tier: string): CrmDealInput {
  return {
    key: dealKey, isNew, contactKey, name: `${who.displayCompany || who.displayName || contactKey} – ${x.need}`, amount: x.budget?.amount ?? null,
    currency: x.budget?.currency ?? null, tier, score: x.score, need: notes(x) ? `${x.need} [Check: ${notes(x)}]` : x.need,
  };
}

/** Which Deal this message belongs to. Within DEAL_GAP_DAYS of the person's last message it's the same conversation,
 *  so their current Deal is updated; after a longer quiet spell it's a new request and gets the next Deal. One atomic
 *  UPDATE, keyed on the message's own time, so re-running the step (a retry) never opens a second Deal. */
export async function dealFor(contactId: string, contactKey: string, at: Date): Promise<string> {
  const gapMs = config().DEAL_GAP_DAYS * 86_400_000;
  const [r] = await db().$queryRaw<{ dealSeq: number }[]>`
    UPDATE "Contact" SET
      "dealSeq" = CASE WHEN "dealTouchedAt" IS NOT NULL AND ${at}::timestamp - "dealTouchedAt" > ${gapMs}::int * interval '1 millisecond'
                       THEN "dealSeq" + 1 ELSE "dealSeq" END,
      "dealTouchedAt" = GREATEST(COALESCE("dealTouchedAt", ${at}::timestamp), ${at}::timestamp)
    WHERE id = ${contactId}::uuid RETURNING "dealSeq"`;
  const seq = r?.dealSeq ?? 1;
  return seq === 1 ? contactKey : `${contactKey}:${seq}`;
}

async function crm(l: LeadRow, msg: MessageRow, who: Identity, x: LeadExtraction) {
  const c = l.contact!;
  const dealKey = await dealFor(c.id, c.key, msg.receivedAt);
  const deal = crmDeal(dealKey, c.crmDealKey !== dealKey, c.key, who, x, l.tier!);
  const record = config().OUTBOUND === "record";
  if (config().CRM_SYNC === "inline" || record) { // the mirror is a local table: nothing to batch
    const [r] = await outbound(l).crm.upsertBatch([{ contact: crmContact(c), deal }]);
    if (r) await db().contact.update({ where: { id: c.id }, data: { crmId: r.contactId, crmDealId: r.dealId, crmDealKey: r.dealKey } });
    return { mode: record ? "mirror" : "inline", contactId: r?.contactId, dealId: r?.dealId };
  }
  // Batched: the crm-batch loop sends up to 100 of these in three requests (see crm-batch.ts).
  await db().outbox.upsert({
    where: { idempotencyKey: `crm:${l.id}` },
    create: { idempotencyKey: `crm:${l.id}`, kind: "crm", tenantId: l.tenantId, sandboxId: l.sandboxId, payload: { contactId: c.id, deal, traceparent: currentTraceparent() ?? null } },
    update: {},
  });
  return { mode: "batch", queued: true };
}

/** SLACK_SHEET_SYNC=batch: leave it in the outbox for the worker loops (send-loops.ts), like the HubSpot step. */
async function queueSend(l: LeadRow, kind: "slack" | "sheet", payload: object) {
  const idempotencyKey = `${kind}:${l.id}`;
  await db().outbox.upsert({ where: { idempotencyKey }, create: { idempotencyKey, kind, tenantId: l.tenantId, sandboxId: l.sandboxId, payload }, update: {} });
  return { mode: "batch", queued: true };
}
const batched = () => config().SLACK_SHEET_SYNC === "batch" && config().OUTBOUND !== "record";

// ---------- notify: hot leads, and leads a person should check; once ----------
async function notify(l: LeadRow, msg: MessageRow, who: Identity, x: Reading) {
  const { notifier } = outbound(l);
  const lid = leadIdOf(msg.channel, msg.externalId);
  const alert = {
    leadId: lid, contactKey: l.contact!.key, name: who.displayName, company: who.displayCompany, need: x.need,
    budget: x.budget ? `${x.budget.amount} ${x.budget.currency}` : null, score: x.score, channel: msg.channel,
    ...(notes(x) && { review: notes(x) }),
  };
  if (batched()) return queueSend(l, "slack", alert);
  const result = await sendOnce(`slack:${l.id}`, { kind: "slack", tenantId: l.tenantId, sandboxId: l.sandboxId, payload: alert },
    async () => (await notifier.hotLead(alert)).id,
    notifier.alreadyPosted ? () => notifier.alreadyPosted!(lid, msg.createdAt) : undefined);
  return { result };
}

// ---------- schedule: the AI writes the three replies, then day 0, 2, 5 for a new contact ----------
/**
 * The writer's own call, only for a new contact who isn't spam. It gets checked facts, not the message. Saved on the
 * lead before anything is scheduled, so a retry doesn't write them twice. If no model can write, the lead isn't held
 * up: null, and the built-in texts are used.
 */
async function writeReplies(l: LeadRow, tenant: TenantInfo, who: Identity, x: Reading): Promise<{ messages: string[]; model?: string; liveMs?: number; usage?: object } | null> {
  if (x.followups?.every((t) => t.trim())) return { messages: x.followups };
  const { llm } = getDeps();
  if (!llm.draft || x.review?.some((r) => r.kind === "unread")) return null; // nothing was read: there are no facts to write from
  try {
    const r = await llm.draft(factsOf(who.displayName, x), await promptRulesFor(tenant, l.sandboxId));
    metrics.llmCalls.inc({ model: r.model });
    await db().lead.update({ where: { id: l.id }, data: { extracted: { ...x, followups: r.messages } as object, suggestedReply: r.messages[0] } });
    return r;
  } catch (e) {
    metrics.draftsFailed.inc();
    console.warn(JSON.stringify({ msg: "replies not written, using the built-in texts", leadId: l.id, error: String((e as Error).message ?? e).slice(0, 300) }));
    return null;
  }
}

async function schedule(l: LeadRow, msg: MessageRow, tenant: TenantInfo, who: Identity, x: Reading) {
  const wrote = await writeReplies(l, tenant, who, x);
  const writer = { writer: wrote ? wrote.model ?? "saved" : "built-in", ...(wrote?.liveMs != null && { liveMs: wrote.liveMs }), ...(wrote?.usage && { usage: wrote.usage }) };
  const c = l.contact!;
  const unitMs = config().FOLLOWUP_UNIT_SECONDS * 1000;
  // Due dates are on the sandbox clock: after "skip ahead 2 days", a new contact's day 2 is two days from the
  // sandbox's now, not already past. Outside the demo the offset is 0.
  const off = await offsetMs(l.sandboxId);
  const createdAt = c.createdAt.getTime() + off;
  // Reply where they wrote: WhatsApp to their number, otherwise email.
  const whatsapp = msg.channel === "whatsapp" && !!who.phone;
  // A lead with something to check never gets an automatic message: its drafts may rest on the AI's mistake.
  // The built-in texts are in English: for anyone else, a person looks first.
  const wrongLanguage = !wrote && !/^en\b/i.test(x.language);
  const mode = x.review?.length || wrongLanguage ? "approval" : await sendModeFor(l.sandboxId);
  const rows = FOLLOWUP_DAYS.map((d, i) => ({
    tenantId: l.tenantId, sandboxId: l.sandboxId, contactId: c.id, n: i + 1, dueAt: new Date(createdAt + d * unitMs),
    text: followupText(i + 1, { displayName: who.displayName, suggestedReply: x.suggestedReply, followups: wrote?.messages }),
    channel: msg.channel, recipient: whatsapp ? who.phone : who.email,
    // Require approval: each waits for a person; Auto-send: approved as drafted.
    approval: mode === "approval" ? ("pending" as const) : ("approved" as const),
  }));
  await db().followup.createMany({ data: rows, skipDuplicates: true });
  const made = await db().followup.findMany({ where: { contactId: c.id }, select: { id: true, dueAt: true } });
  if (l.sandboxId && config().QUEUE_BACKEND === "qstash") {
    // A demo board on QStash: each delayed job is a paid message from a shared daily quota, and the visitor moves
    // time with "Skip ahead" (which sends what is due) anyway. So send what is due now, queue nothing.
    // The sweeper still catches anything left overdue.
    const now = Date.now() + off;
    for (const f of made) if (f.dueAt.getTime() <= now) await sendFollowup(f.id);
    return { followups: made.length, unitSeconds: config().FOLLOWUP_UNIT_SECONDS, queued: 0, ...writer };
  }
  for (const f of made) {
    await queue().enqueue("send-followup", { followupId: f.id }, { dedupeId: `followup-${f.id}`, delayMs: f.dueAt.getTime() - (Date.now() + off) });
  }
  return { followups: made.length, unitSeconds: config().FOLLOWUP_UNIT_SECONDS, ...writer };
}

// ---------- sheet: every lead, spam included, written last ----------
async function sheet(l: LeadRow, msg: MessageRow, x: Reading) {
  const lid = leadIdOf(msg.channel, msg.externalId);
  const row: SheetRow = {
    leadId: lid, receivedAt: msg.receivedAt.toISOString(), channel: msg.channel, contactKey: l.contact?.key ?? "", merged: l.merged, mergedBy: l.mergedBy ?? "",
    name: x.name ?? "", company: x.company ?? "", need: x.need, budgetAmount: x.budget?.amount ?? null, budgetCurrency: x.budget?.currency ?? null,
    timeline: x.timeline ?? "", urgency: x.urgency, language: x.language, score: x.score, tier: l.tier!, reason: notes(x) ? `${x.reason} [Check: ${notes(x)}]` : x.reason,
  };
  if (batched()) return queueSend(l, "sheet", row);
  const { sheet: s } = outbound(l);
  const result = await sendOnce(`sheet:${l.id}`, { kind: "sheet", tenantId: l.tenantId, sandboxId: l.sandboxId, payload: row },
    async () => { await s.append(row); return lid; },
    async () => ((await s.has(lid)) ? lid : null));
  return { result };
}
