// The HubSpot batcher. The crm step only queues an Outbox row; this loop (one per worker, any number of workers)
// takes up to 100 queued rows with FOR UPDATE SKIP LOCKED and sends them in three requests. With 1,000 leads
// that is about 30 requests instead of 3,000, and the shared RollingLimiter keeps every worker together under
// HubSpot's 100 per 10 s. Upserts are keyed (lr_key, lr_deal_key), so sending a row twice is harmless:
// a row stuck in `sending` (its worker died) is simply sent again after STALE_MS.
import { db } from "@lr/db";
import type { CrmDealInput } from "@lr/core";
import { getDeps } from "./deps";
import { crmContact } from "./pipeline";
import { contextFrom, linkFrom, withSpan } from "./telemetry";

const STALE_MS = 60_000;
const MAX_ATTEMPTS = 10;
type Picked = { idempotencyKey: string; payload: { contactId: string; deal: CrmDealInput; traceparent?: string | null }; attempts: number; createdAt: Date };

export async function syncCrmBatch(limit = 100): Promise<number> {
  const picked = await db().$queryRaw<Picked[]>`
    WITH p AS (
      SELECT "idempotencyKey" FROM "Outbox"
      WHERE kind = 'crm' AND (state = 'queued' OR (state = 'sending' AND "sendingSince" < now() - ${STALE_MS}::int * interval '1 millisecond'))
      ORDER BY "createdAt" LIMIT ${limit} FOR UPDATE SKIP LOCKED)
    UPDATE "Outbox" o SET state = 'sending', "sendingSince" = now(), attempts = o.attempts + 1, "updatedAt" = now()
    FROM p WHERE o."idempotencyKey" = p."idempotencyKey"
    RETURNING o."idempotencyKey", o.payload, o.attempts, o."createdAt"`;
  if (!picked.length) return 0;
  // Oldest first, so when one contact has several leads in the batch the newest deal wins.
  picked.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  // The batch's span joins the oldest lead's trace (so a lone lead's trace runs webhook -> HubSpot) and links the rest.
  const [first, ...rest] = picked;
  const links = rest.flatMap((p) => { const l = linkFrom(p.payload.traceparent); return l ? [l] : []; });
  return withSpan("crm batch", { "lr.batch_size": picked.length }, () => send(picked), { parent: contextFrom(first!.payload.traceparent), links });
}

/** Rows queued before deals had their own key (20 Dec 2026) carry only contactKey: that was the person's one deal. */
const withKey = (d: CrmDealInput): CrmDealInput => ({ ...d, key: d.key ?? d.contactKey, isNew: d.isNew ?? false });

async function send(picked: Picked[]): Promise<number> {
  const keys = picked.map((p) => p.idempotencyKey);
  try {
    const contacts = await db().contact.findMany({ where: { id: { in: [...new Set(picked.map((p) => p.payload.contactId))] } } });
    const byId = new Map(contacts.map((c) => [c.id, c]));
    // The contact is read now, not when the lead was queued, so HubSpot gets its latest state (a reply, a new email).
    const items = picked.flatMap((p) => { const c = byId.get(p.payload.contactId); return c ? [{ contact: crmContact(c), deal: withKey(p.payload.deal) }] : []; });
    const results = await getDeps().crm.upsertBatch(items);
    // Results come per deal, oldest first, so a contact ends on its newest deal.
    for (const r of results) {
      await db().contact.updateMany({ where: { key: r.key, id: { in: contacts.map((c) => c.id) } }, data: { crmId: r.contactId, crmDealId: r.dealId, crmDealKey: r.dealKey } });
    }
    await db().outbox.updateMany({ where: { idempotencyKey: { in: keys } }, data: { state: "sent", lastError: null } });
    return picked.length;
  } catch (e) {
    const err = String((e as Error).message ?? e).slice(0, 1000);
    await db().outbox.updateMany({ where: { idempotencyKey: { in: keys }, attempts: { lt: MAX_ATTEMPTS } }, data: { state: "queued", sendingSince: null, lastError: err } });
    await db().outbox.updateMany({ where: { idempotencyKey: { in: keys }, attempts: { gte: MAX_ATTEMPTS } }, data: { state: "failed", lastError: err } });
    throw e;
  }
}

/** Runs until stop() is called: a batch whenever rows are waiting, otherwise a check every second. */
export function startCrmBatcher(o: { intervalMs?: number; onError?: (e: Error) => void } = {}) {
  let running = true;
  let wake: (() => void) | undefined;
  const done = (async () => {
    while (running) {
      let n = 0;
      try { n = await syncCrmBatch(); } catch (e) { o.onError?.(e as Error); }
      if (n < 100 && running) await new Promise<void>((r) => { wake = r; setTimeout(r, o.intervalMs ?? 1000); });
    }
  })();
  return { stop: async () => { running = false; wake?.(); await done; } };
}
