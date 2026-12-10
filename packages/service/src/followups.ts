// The send-followup job. A reply stops the sequence by setting Contact.repliedAt; this handler checks it when the
// follow-up is due, so stopping never needs to find and cancel queued jobs (and works the same on BullMQ and QStash).
// Follow-up #1 is the day-0 acknowledgement of their first message and always goes, as in the n8n edition.
// At most once: a send that died mid-flight is marked failed, not repeated (there's no way to ask "did it arrive?").
import { db } from "@lr/db";
import { getDeps } from "./deps";
import { sendOnce } from "./outbox";
import { metrics, withSpan } from "./telemetry";

export type FollowupResult = { followupId: string; outcome: "sent" | "stopped" | "not-scheduled" | "missing" | string };

export function sendFollowup(followupId: string): Promise<FollowupResult> {
  return withSpan("send followup", { "lr.followup_id": followupId }, async () => {
    const r = await sendIt(followupId);
    metrics.followups.inc({ outcome: r.outcome });
    return r;
  });
}

async function sendIt(followupId: string): Promise<FollowupResult> {
  const f = await db().followup.findUnique({ where: { id: followupId }, include: { contact: { select: { repliedAt: true } } } });
  if (!f) return { followupId, outcome: "missing" };
  if (f.state !== "scheduled") return { followupId, outcome: "not-scheduled" };
  if (f.n > 1 && f.contact.repliedAt) {
    await db().followup.update({ where: { id: f.id }, data: { state: "stopped", stoppedReason: "lead replied" } });
    return { followupId, outcome: "stopped" };
  }
  const to = f.channel === "whatsapp" ? { phone: f.recipient, email: null } : { email: f.recipient, phone: null };
  const result = await sendOnce(`followup:${f.id}`, { kind: "followup", tenantId: f.tenantId, sandboxId: f.sandboxId, payload: { n: f.n, to } },
    async () => (await getDeps().sender.send({ followupId: f.id, n: f.n, channel: f.channel, to, text: f.text })).id);
  await db().followup.update({ where: { id: f.id }, data: result === "skipped-unknown" ? { state: "stopped", stoppedReason: "delivery unknown after a crash; not re-sent" } : { state: "sent", sentAt: new Date() } });
  return { followupId, outcome: result };
}

/**
 * Sends every scheduled follow-up due by `now`, oldest first. Used by "skip ahead" (one sandbox, its virtual now)
 * and by the sweeper (every sandbox, real time minus a grace period, for timers a queue lost). The queued job for
 * a follow-up sent here later finds it no longer scheduled and does nothing.
 */
export async function runDueFollowups(o: { sandboxId?: string; now: Date; limit?: number }) {
  const due = await db().followup.findMany({
    where: { state: "scheduled", dueAt: { lte: o.now }, ...(o.sandboxId !== undefined ? { sandboxId: o.sandboxId } : {}) },
    orderBy: [{ dueAt: "asc" }, { n: "asc" }],
    take: o.limit ?? 200,
    select: { id: true },
  });
  const out: FollowupResult[] = [];
  for (const f of due) {
    // One busy or failing follow-up (another worker is sending it) must not hold up the rest.
    try { out.push(await sendFollowup(f.id)); } catch (e) { out.push({ followupId: f.id, outcome: `error: ${(e as Error).message}` }); }
  }
  return out;
}
