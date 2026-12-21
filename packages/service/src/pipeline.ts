// One lead, start to finish: extract -> dedupe -> crm -> notify -> schedule -> sheet.
// Each step is recorded in LeadStep. A retried job skips the steps already done, and every step is safe to run
// twice (the database decides duplicates, side effects go through the outbox), so a worker can die anywhere.
// Same behavior as the n8n edition; the shared suite checks both by their side effects.
import {
  FOLLOWUP_DAYS, companyDomain, decideMatch, followupText, identityOf, leadId as leadIdOf, dedupeLockKey, newContactKey, tierOf,
  type ContactLike, type CrmContactInput, type CrmDealInput, type Identity, type InboundMessage, type LeadExtraction, type SheetRow,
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

export async function runLead(messageId: string): Promise<RunResult> {
  const msg = await loadMessage(messageId);
  if (!msg) return { messageId, outcome: "missing" };
  if (msg.status === "done") return { messageId, outcome: "already-done" };
  // Continue the trace the webhook started (stored on the row), whichever queue brought the job here.
  return withSpan("process lead", { "lr.message_id": messageId, "lr.channel": msg.channel }, () => processMessage(msg), { parent: contextFrom(msg.traceparent) });
}

async function processMessage(msg: MessageRow): Promise<RunResult> {
  const messageId = msg.id;
  const tenant = await tenantById(msg.tenantId);
  if (!tenant) throw new Error(`tenant ${msg.tenantId} not found`);
  await db().inboundMessage.update({ where: { id: messageId }, data: { status: "processing" } });
  const lead = await db().lead.upsert({ where: { messageId }, create: { messageId, tenantId: msg.tenantId, sandboxId: msg.sandboxId }, update: {} });
  const id = lead.id;
  const wire = toInbound(msg);

  await step(id, "extract", async () => {
    const { value, model, liveMs } = await getDeps().llm.extract(wire, await promptRulesFor(tenant, msg.sandboxId));
    const tier = tierOf(value);
    metrics.llmCalls.inc({ model });
    metrics.llmCost.inc(0); // the free tiers and the mock cost nothing; the counter is here so paid models can add to it
    await db().lead.update({ where: { id }, data: { extracted: value as object, score: value.score, tier, reason: value.reason, suggestedReply: value.suggestedReply, model } });
    // liveMs: a replayed answer arrives at once, so the board shows how long the model took when it was recorded.
    return { model, score: value.score, tier, ...(liveMs != null && { liveMs }) };
  });

  const loaded = async () => db().lead.findUniqueOrThrow({ where: { id }, include: { contact: true } });
  let l = await loaded();
  const x = l.extracted as unknown as LeadExtraction;
  const who = identityOf(wire, x, tenant.defaultRegion as Parameters<typeof identityOf>[2]);
  const spam = l.tier === "spam";

  await step(id, "dedupe", async () => (spam ? "skipped" : dedupe(l, msg, tenant, who)));
  l = await loaded();
  await step(id, "crm", async () => (spam ? "skipped" : crm(l, msg, who, x)));
  await step(id, "notify", async () => (spam || l.tier !== "hot" ? "skipped" : notify(l, msg, who, x)));
  await step(id, "schedule", async () => (spam || l.merged ? "skipped" : schedule(l, msg, who, x)));
  await step(id, "sheet", async () => sheet(l, msg, x));

  await db().$transaction([
    db().lead.update({ where: { id }, data: { completedAt: new Date() } }),
    db().inboundMessage.update({ where: { id: messageId }, data: { status: "done" } }),
  ]);
  metrics.leadE2e.observe({ tier: l.tier ?? "unknown" }, (Date.now() - msg.createdAt.getTime()) / 1000);
  return { messageId, outcome: "processed", leadId: id, tier: l.tier ?? undefined };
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
    const now = new Date();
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
export function crmDeal(dealKey: string, isNew: boolean, contactKey: string, who: Identity, x: LeadExtraction, tier: string): CrmDealInput {
  return {
    key: dealKey, isNew, contactKey, name: `${who.displayCompany || who.displayName || contactKey} – ${x.need}`, amount: x.budget?.amount ?? null,
    currency: x.budget?.currency ?? null, tier, score: x.score, need: x.need,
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

// ---------- notify: hot leads only, once ----------
async function notify(l: LeadRow, msg: MessageRow, who: Identity, x: LeadExtraction) {
  const { notifier } = outbound(l);
  const lid = leadIdOf(msg.channel, msg.externalId);
  const alert = {
    leadId: lid, contactKey: l.contact!.key, name: who.displayName, company: who.displayCompany, need: x.need,
    budget: x.budget ? `${x.budget.amount} ${x.budget.currency}` : null, score: x.score, channel: msg.channel,
  };
  const result = await sendOnce(`slack:${l.id}`, { kind: "slack", tenantId: l.tenantId, sandboxId: l.sandboxId, payload: alert },
    async () => (await notifier.hotLead(alert)).id,
    notifier.alreadyPosted ? () => notifier.alreadyPosted!(lid) : undefined);
  return { result };
}

// ---------- schedule: day 0, 2, 5 for a new contact ----------
async function schedule(l: LeadRow, msg: MessageRow, who: Identity, x: LeadExtraction) {
  const c = l.contact!;
  const unitMs = config().FOLLOWUP_UNIT_SECONDS * 1000;
  // Due dates are on the sandbox clock: after "skip ahead 2 days", a new contact's day 2 is two days from the
  // sandbox's now, not already past. Outside the demo the offset is 0.
  const off = await offsetMs(l.sandboxId);
  const createdAt = c.createdAt.getTime() + off;
  // Reply where they wrote: WhatsApp to their number, otherwise email.
  const whatsapp = msg.channel === "whatsapp" && !!who.phone;
  const mode = await sendModeFor(l.sandboxId);
  const rows = FOLLOWUP_DAYS.map((d, i) => ({
    tenantId: l.tenantId, sandboxId: l.sandboxId, contactId: c.id, n: i + 1, dueAt: new Date(createdAt + d * unitMs),
    text: followupText(i + 1, { displayName: who.displayName, need: x.need, suggestedReply: x.suggestedReply, followups: x.followups }),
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
    return { followups: made.length, unitSeconds: config().FOLLOWUP_UNIT_SECONDS, queued: 0 };
  }
  for (const f of made) {
    await queue().enqueue("send-followup", { followupId: f.id }, { dedupeId: `followup-${f.id}`, delayMs: f.dueAt.getTime() - (Date.now() + off) });
  }
  return { followups: made.length, unitSeconds: config().FOLLOWUP_UNIT_SECONDS };
}

// ---------- sheet: every lead, spam included, written last ----------
async function sheet(l: LeadRow, msg: MessageRow, x: LeadExtraction) {
  const lid = leadIdOf(msg.channel, msg.externalId);
  const row: SheetRow = {
    leadId: lid, receivedAt: msg.receivedAt.toISOString(), channel: msg.channel, contactKey: l.contact?.key ?? "", merged: l.merged, mergedBy: l.mergedBy ?? "",
    name: x.name ?? "", company: x.company ?? "", need: x.need, budgetAmount: x.budget?.amount ?? null, budgetCurrency: x.budget?.currency ?? null,
    timeline: x.timeline ?? "", urgency: x.urgency, language: x.language, score: x.score, tier: l.tier!, reason: x.reason,
  };
  const { sheet: s } = outbound(l);
  const result = await sendOnce(`sheet:${l.id}`, { kind: "sheet", tenantId: l.tenantId, sandboxId: l.sandboxId, payload: row },
    async () => { await s.append(row); return lid; },
    async () => ((await s.has(lid)) ? lid : null));
  return { result };
}
