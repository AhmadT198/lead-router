// Intake: store the message, queue one job, answer. No AI on the request path, so webhooks answer in milliseconds.
//
// Idempotency is the database's job: (tenant, sandbox, channel, externalId) is unique. A message delivered twice
// (Meta retries webhooks; people double-click) inserts once and is queued once. The queue also dedupes on the
// message id, so even a retried enqueue can't make a second job.
//
// The gap: if the process dies after the insert and before the enqueue, the row stays "queued" with no job.
// The sweeper (sweep.ts) re-enqueues such rows; that is safe for the same reason (dedupe on the message id).
import { InboundMessage, type Queue } from "@lr/core";
import { db, Prisma } from "@lr/db";
import { currentTraceparent, metrics, withSpan } from "./telemetry";

export type IntakeContext = { tenantId: string; sandboxId: string; traceparent?: string };
export type IntakeResult = { externalId: string; status: "queued" | "duplicate"; messageId: string | null };

export function intake(messages: InboundMessage[], ctx: IntakeContext, queue: Queue): Promise<IntakeResult[]> {
  return withSpan("intake", { "lr.messages": messages.length }, () => store(messages, ctx, queue));
}

async function store(messages: InboundMessage[], ctx: IntakeContext, queue: Queue): Promise<IntakeResult[]> {
  // The worker continues this trace from the row: the span here if tracing is on, else the caller's header.
  const traceparent = currentTraceparent() ?? ctx.traceparent ?? null;
  const out: IntakeResult[] = [];
  for (const raw of messages) {
    const m = InboundMessage.parse(raw);
    let id: string;
    try {
      const row = await db().inboundMessage.create({
        data: {
          tenantId: ctx.tenantId, sandboxId: ctx.sandboxId, channel: m.channel, externalId: m.externalId,
          fromName: m.from.name ?? null, fromEmail: m.from.email ?? null, fromPhone: m.from.phone ?? null,
          body: m.body, receivedAt: new Date(m.receivedAt), traceparent,
        },
        select: { id: true },
      });
      id = row.id;
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
        out.push({ externalId: m.externalId, status: "duplicate", messageId: null });
        metrics.intake.inc({ channel: m.channel, result: "duplicate" });
        metrics.duplicates.inc({ kind: "resend" });
        continue;
      }
      throw e;
    }
    await queue.enqueue("process-lead", { messageId: id }, { dedupeId: id });
    out.push({ externalId: m.externalId, status: "queued", messageId: id });
    metrics.intake.inc({ channel: m.channel, result: "queued" });
  }
  return out;
}
