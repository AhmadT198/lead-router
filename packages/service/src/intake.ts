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

export type IntakeContext = { tenantId: string; sandboxId: string; traceparent?: string };
export type IntakeResult = { externalId: string; status: "queued" | "duplicate"; messageId: string | null };

export async function intake(messages: InboundMessage[], ctx: IntakeContext, queue: Queue): Promise<IntakeResult[]> {
  const out: IntakeResult[] = [];
  for (const raw of messages) {
    const m = InboundMessage.parse(raw);
    let id: string;
    try {
      const row = await db().inboundMessage.create({
        data: {
          tenantId: ctx.tenantId, sandboxId: ctx.sandboxId, channel: m.channel, externalId: m.externalId,
          fromName: m.from.name ?? null, fromEmail: m.from.email ?? null, fromPhone: m.from.phone ?? null,
          body: m.body, receivedAt: new Date(m.receivedAt), traceparent: ctx.traceparent ?? null,
        },
        select: { id: true },
      });
      id = row.id;
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
        out.push({ externalId: m.externalId, status: "duplicate", messageId: null });
        continue;
      }
      throw e;
    }
    await queue.enqueue("process-lead", { messageId: id }, { dedupeId: id });
    out.push({ externalId: m.externalId, status: "queued", messageId: id });
  }
  return out;
}
