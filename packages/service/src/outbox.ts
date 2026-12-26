// Exactly-once side effects (ported from ops-agent's outbox). One row per side effect, keyed by what it is
// ("slack:<leadId>", "followup:<id>"). Before sending, a worker claims the row with a compare-and-swap:
//   queued                      -> sending   "claimed": send it
//   sending, older than staleMs -> sending   "stale": an earlier attempt died mid-send; check before re-sending
//   sending, recent             ->           "busy": someone else is sending right now
//   sent                        ->           "sent": done already, skip
// Marking sent is a separate transaction, so a crash between the send and the mark is a real, tested case.
import { UnknownOutcome } from "@lr/adapters";
import { db } from "@lr/db";

export type ClaimResult = "claimed" | "stale" | "busy" | "sent" | "failed";
type Kind = "crm" | "sheet" | "slack" | "followup";

export async function claim(key: string, o: { kind: Kind; tenantId: string; sandboxId: string; payload: object; staleMs?: number }): Promise<ClaimResult> {
  await db().outbox.upsert({
    where: { idempotencyKey: key },
    create: { idempotencyKey: key, kind: o.kind, tenantId: o.tenantId, sandboxId: o.sandboxId, payload: o.payload },
    update: {},
  });
  const staleMs = o.staleMs ?? 30_000;
  const rows = await db().$queryRaw<{ prev: string }[]>`
    WITH prev AS (SELECT state::text AS state FROM "Outbox" WHERE "idempotencyKey" = ${key} FOR UPDATE)
    UPDATE "Outbox" o SET state = 'sending', "sendingSince" = now(), attempts = o.attempts + 1, "updatedAt" = now()
    FROM prev
    WHERE o."idempotencyKey" = ${key}
      AND (prev.state = 'queued' OR (prev.state = 'sending' AND o."sendingSince" < now() - ${Math.round(staleMs)}::int * interval '1 millisecond'))
    RETURNING prev.state AS prev`;
  if (rows[0]) return rows[0].prev === "queued" ? "claimed" : "stale";
  const now = await db().outbox.findUniqueOrThrow({ where: { idempotencyKey: key }, select: { state: true } });
  return now.state === "sent" ? "sent" : now.state === "failed" ? "failed" : "busy";
}

export async function markSent(key: string, providerId: string | null) {
  await db().outbox.update({ where: { idempotencyKey: key }, data: { state: "sent", providerId, lastError: null } });
}
/** Gives the claim back so a retry can take it (the send failed before anything went out). */
export async function release(key: string, err: unknown) {
  await db().outbox.update({ where: { idempotencyKey: key }, data: { state: "queued", sendingSince: null, lastError: String((err as Error)?.message ?? err).slice(0, 1000) } });
}
/** It may or may not have gone out: `sending` but already stale, so whoever takes it next checks first. */
export async function markUnsure(keys: string[], err: unknown) {
  await db().outbox.updateMany({ where: { idempotencyKey: { in: keys } }, data: { state: "sending", sendingSince: new Date(0), lastError: String((err as Error)?.message ?? err).slice(0, 1000) } });
}
export async function markFailed(key: string, why: string) {
  await db().outbox.update({ where: { idempotencyKey: key }, data: { state: "failed", lastError: why.slice(0, 1000) } });
}

/** claim -> (reconcile if stale) -> send -> mark. Returns what happened, for the step's detail. */
export async function sendOnce(
  key: string,
  o: { kind: Kind; tenantId: string; sandboxId: string; payload: object; staleMs?: number },
  send: () => Promise<string | null>,
  /** For a stale claim: did the earlier attempt go out? Return its id, or null if not. Undefined: can't tell. */
  reconcile?: () => Promise<string | null>,
): Promise<"sent" | "already-sent" | "reconciled" | "busy" | "skipped-unknown"> {
  let c = await claim(key, o);
  if (c === "busy") {
    // Someone holds the claim: either sending right now, or a worker that died mid-send, whose claim only turns stale
    // after staleMs. The job's quick retries (2 s, then 4 s) are all used up before that, so a crashed worker's row
    // sent its lead to the dead letters (seen in the worker-kill load run). Wait until the claim would be stale, then
    // look once more: by then a live sender has finished ("sent"), or a dead one's claim is "stale" and gets checked.
    const row = await db().outbox.findUnique({ where: { idempotencyKey: key }, select: { sendingSince: true } });
    const staleMs = o.staleMs ?? 30_000;
    const waitMs = row?.sendingSince ? Math.min(staleMs, row.sendingSince.getTime() + staleMs - Date.now()) + 250 : 0;
    if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));
    c = await claim(key, o);
  }
  if (c === "sent") return "already-sent";
  if (c === "busy") throw new Error(`${key} is being sent by another worker`); // the job retries shortly
  if (c === "failed") return "skipped-unknown";
  if (c === "stale") {
    if (!reconcile) {
      // No way to ask the provider: never risk sending twice to a real person. Give up on this one, visibly.
      await markFailed(key, "an earlier attempt died mid-send and delivery can't be checked; not re-sent");
      return "skipped-unknown";
    }
    let found: string | null;
    try {
      found = await reconcile();
    } catch (e) {
      // Still unknown whether it went out. Stay `sending` (never `queued`, which would send without checking)
      // but stale again, so the next attempt checks again instead of waiting out a fresh claim.
      await markUnsure([key], e);
      throw e;
    }
    if (found !== null) { await markSent(key, found); return "reconciled"; }
  }
  let id: string | null;
  try { id = await send(); } catch (e) {
    // It may have gone out (a timeout, a 5xx): where the service can be asked, the next attempt asks before sending.
    if (e instanceof UnknownOutcome && reconcile) await markUnsure([key], e); else await release(key, e);
    throw e;
  }
  await markSent(key, id);
  return "sent";
}
