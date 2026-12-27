// The send-followup job. A reply stops the sequence by setting Contact.repliedAt; this handler checks it when the
// follow-up is due, so stopping never needs to find and cancel queued jobs (and works the same on BullMQ and QStash).
// Follow-up #1 is the day-0 acknowledgement of their first message and always goes, as in the n8n edition.
// At most once: a send that died mid-flight is marked failed, not repeated (there's no way to ask "did it arrive?").
import { db } from "@lr/db";
import { offsetMs } from "./clock";
import { config } from "./config";
import { outbound } from "./deps";
import { norm } from "./standins";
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
  // Require approval: a due follow-up nobody approved yet waits. Approving it sends it then (approveFollowup).
  if (f.approval !== "approved") return { followupId, outcome: "awaiting-approval" };
  const to = f.channel === "whatsapp" ? { phone: f.recipient, email: null } : { email: f.recipient, phone: null };
  if (!realSendAllowed(f.recipient)) {
    await db().followup.update({ where: { id: f.id }, data: { state: "stopped", stoppedReason: "recipient not on FOLLOWUP_REAL_ALLOWLIST; not sent" } });
    return { followupId, outcome: "not-allowed" };
  }
  const result = await sendOnce(`followup:${f.id}`, { kind: "followup", tenantId: f.tenantId, sandboxId: f.sandboxId, payload: { n: f.n, to } },
    async () => (await outbound(f).sender.send({ followupId: f.id, n: f.n, channel: f.channel, to, text: f.text })).id);
  await db().followup.update({ where: { id: f.id }, data: result === "skipped-unknown" ? { state: "stopped", stoppedReason: "delivery unknown after a crash; not re-sent" } : { state: "sent", sentAt: new Date(Date.now() + (await offsetMs(f.sandboxId))) } });
  return { followupId, outcome: result };
}

/** Real follow-ups (FOLLOWUP_MODE=real, not OUTBOUND=record) go only to the allowlist; the mock and the record mode to anyone. */
export function realSendAllowed(recipient: string | null): boolean {
  const c = config();
  if (c.FOLLOWUP_MODE !== "real" || c.OUTBOUND === "record") return true;
  const list = c.FOLLOWUP_REAL_ALLOWLIST.split(",").map((s) => s.trim()).filter(Boolean).map(norm);
  return !!recipient && list.includes(norm(recipient));
}

/**
 * Sends every scheduled follow-up due by `now`, oldest first. Used by "skip ahead" (one sandbox, its virtual now)
 * and by the sweeper (every sandbox, real time minus a grace period, for timers a queue lost). The queued job for
 * a follow-up sent here later finds it no longer scheduled and does nothing.
 */
export async function runDueFollowups(o: { sandboxId?: string; now: Date; limit?: number }) {
  const due = await db().followup.findMany({
    where: {
      state: "scheduled", dueAt: { lte: o.now }, ...(o.sandboxId !== undefined ? { sandboxId: o.sandboxId } : {}),
      // Unapproved ones are left alone (they'd fill every batch while they wait), except to stop them after a reply.
      OR: [{ approval: "approved" }, { contact: { repliedAt: { not: null } }, n: { gt: 1 } }],
    },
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

export type ApprovalAction = { action: "approve" | "edit" | "reject"; text?: string };

/**
 * A person's decision on one follow-up of a board: approve (optionally with edited text), edit the text of one that
 * is already approved (Auto-send), or reject it. An approved follow-up that is already due goes out now.
 * Returns null when there is no such follow-up on the board or it already went out or stopped.
 */
export async function decideFollowup(sandboxId: string, id: string, a: ApprovalAction, now: Date): Promise<FollowupResult | { outcome: "saved" } | null> {
  const f = await db().followup.findFirst({ where: { id, sandboxId, state: "scheduled" } });
  if (!f) return null;
  const edited = a.text !== undefined && a.text.trim() !== f.text ? { text: a.text.trim(), originalText: f.originalText ?? f.text } : {};
  if (a.action === "reject") {
    const r = await db().followup.updateMany({ where: { id, state: "scheduled" }, data: { state: "stopped", approval: "rejected", stoppedReason: f.approval === "approved" ? "cancelled by you" : "rejected by you" } });
    return r.count ? { followupId: id, outcome: "rejected" } : null;
  }
  if (a.action === "edit") {
    await db().followup.updateMany({ where: { id, state: "scheduled" }, data: edited });
    return { outcome: "saved" };
  }
  if (f.approval === "approved") { // already approved (Auto-send, or approved before): only the text can change
    await db().followup.updateMany({ where: { id, state: "scheduled" }, data: edited });
    return { followupId: id, outcome: "approved" };
  }
  // Only the request that moves it from pending to approved sends it: two approvals at once must not both send.
  const r = await db().followup.updateMany({ where: { id, state: "scheduled", approval: "pending" }, data: { ...edited, approval: "approved", approvedAt: now } });
  if (!r.count) return { followupId: id, outcome: "approved" };
  if (f.dueAt.getTime() <= now.getTime()) return sendFollowup(id);
  return { followupId: id, outcome: "approved" };
}

/**
 * Switching a board to Auto-send approves what was waiting, and sends what is already due. Except for a lead with
 * something to check (core/safety.ts): its messages wait for a person whatever the mode.
 */
export async function approveAllWaiting(sandboxId: string, now: Date) {
  const toCheck = await db().$queryRaw<{ id: string }[]>`
    SELECT DISTINCT "contactId"::text AS id FROM "Lead"
    WHERE "sandboxId" = ${sandboxId} AND "contactId" IS NOT NULL AND NOT merged AND jsonb_array_length(coalesce(extracted->'review', '[]'::jsonb)) > 0`;
  await db().followup.updateMany({ where: { sandboxId, state: "scheduled", approval: "pending", contactId: { notIn: toCheck.map((c) => c.id) } }, data: { approval: "approved", approvedAt: now } });
  return runDueFollowups({ sandboxId, now });
}
