// The send-followup job. A reply stops the sequence by setting Contact.repliedAt; this handler checks it when the
// follow-up is due, so stopping never needs to find and cancel queued jobs (and works the same on BullMQ and QStash).
// Follow-up #1 is the day-0 acknowledgement of their first message and always goes, as in the n8n edition.
// At most once: a send that died mid-flight is marked failed, not repeated (there's no way to ask "did it arrive?").
import { db } from "@lr/db";
import { getDeps } from "./deps";
import { sendOnce } from "./outbox";

export type FollowupResult = { followupId: string; outcome: "sent" | "stopped" | "not-scheduled" | "missing" | string };

export async function sendFollowup(followupId: string): Promise<FollowupResult> {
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
