// The safety net for the one gap in intake: a message stored but never queued (the process died between the two),
// or one whose job vanished. Rows still "queued" or "processing" after a grace period are queued again.
// Safe to run on every worker at once: the queue dedupes on the message id, and the pipeline skips finished steps.
import type { Queue } from "@lr/core";
import { db } from "@lr/db";
import { runDueFollowups } from "./followups";

export async function sweepStuck(queue: Queue, o: { olderThanMs?: number; limit?: number; now?: Date } = {}): Promise<number> {
  const cutoff = new Date((o.now ?? new Date()).getTime() - (o.olderThanMs ?? 60_000));
  const stuck = await db().inboundMessage.findMany({
    where: { status: { in: ["queued", "processing"] }, createdAt: { lt: cutoff } },
    select: { id: true },
    orderBy: { createdAt: "asc" },
    take: o.limit ?? 500,
  });
  for (const m of stuck) await queue.enqueue("process-lead", { messageId: m.id }, { dedupeId: m.id, redelivery: true });
  return stuck.length;
}

/** Follow-ups more than a minute overdue whose timer never fired (a lost job, a queue outage): send them now. */
export async function sweepFollowups(o: { olderThanMs?: number; now?: Date } = {}) {
  return runDueFollowups({ now: new Date((o.now ?? new Date()).getTime() - (o.olderThanMs ?? 60_000)) });
}
