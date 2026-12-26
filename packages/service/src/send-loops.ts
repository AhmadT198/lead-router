// Slack alerts and sheet rows from worker loops (SLACK_SHEET_SYNC=batch). The pipeline only queues Outbox rows; these
// loops send them at the pace each service accepts, whatever the number of workers:
//   Slack   one post per SLACK_MS_PER_ALERT across all workers (Slack allows about one a second per channel)
//   Sheets  every waiting row in one append, one worker at a time (Google counts requests, not rows)
// Unlike HubSpot's keyed upserts, a repeated post or append makes a second copy. So a row whose outcome is unknown
// (its worker died, or the service gave no clear answer) is looked up in Slack or the sheet before it is sent again.
import { UnknownOutcome } from "@lr/adapters";
import { LockBusy, type HotLeadAlert, type SheetRow } from "@lr/core";
import { db } from "@lr/db";
import { config } from "./config";
import { getDeps } from "./deps";
import { markSent, markUnsure } from "./outbox";

const STALE_MS = 60_000; // well past the 15 s a request may take
const MAX_ATTEMPTS = 40; // with the loops' backoff, a few minutes of a service being down
const SHEET_ROWS = 500;
type Kind = "slack" | "sheet";
type Picked<P> = { idempotencyKey: string; payload: P; prev: "queued" | "sending"; createdAt: Date };

const waiting = (kind: Kind) => db().outbox.findFirst({
  where: { kind, OR: [{ state: "queued" }, { state: "sending", sendingSince: { lt: new Date(Date.now() - STALE_MS) } }] }, select: { idempotencyKey: true },
});

/** Takes up to `limit` rows, oldest first; one that keeps failing goes behind the others. `prev` says whether an earlier attempt may already have sent the row. */
async function take<P>(kind: Kind, limit: number): Promise<Picked<P>[]> {
  const rows = await db().$queryRaw<Picked<P>[]>`
    WITH p AS (
      SELECT "idempotencyKey", state::text AS prev FROM "Outbox"
      WHERE kind = ${kind}::"OutboxKind" AND (state = 'queued' OR (state = 'sending' AND "sendingSince" < now() - ${STALE_MS}::int * interval '1 millisecond'))
      ORDER BY attempts, "createdAt" LIMIT ${limit} FOR UPDATE SKIP LOCKED)
    UPDATE "Outbox" o SET state = 'sending', "sendingSince" = now(), attempts = o.attempts + 1, "updatedAt" = now()
    FROM p WHERE o."idempotencyKey" = p."idempotencyKey"
    RETURNING o."idempotencyKey", o.payload, p.prev, o."createdAt"`;
  return rows.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
}

/** After an error: unsure rows stay stale (looked up next time), the rest go back in the queue; too many tries: failed. */
async function giveBack(rows: Picked<unknown>[], e: unknown, unsure: (r: Picked<unknown>) => boolean) {
  const lastError = String((e as Error)?.message ?? e).slice(0, 1000);
  const keys = (u: boolean) => rows.filter((r) => unsure(r) === u).map((r) => r.idempotencyKey);
  await markUnsure(keys(true), e);
  await db().outbox.updateMany({ where: { idempotencyKey: { in: keys(false) } }, data: { state: "queued", sendingSince: null, lastError } });
  await db().outbox.updateMany({ where: { idempotencyKey: { in: rows.map((r) => r.idempotencyKey) }, attempts: { gte: MAX_ATTEMPTS } }, data: { state: "failed", lastError } });
}

/** Posts the oldest waiting alert. Returns how many rows it settled (0 or 1). */
export async function sendNextAlert(): Promise<number> {
  if (!(await waiting("slack"))) return 0;
  const { notifier, slackPace } = getDeps();
  await slackPace.take(); // before claiming, so a claim never ages while it waits its turn
  const [row] = await take<HotLeadAlert>("slack", 1);
  if (!row) return 0; // another worker took it
  let checked = row.prev === "queued", posted = false;
  try {
    if (!checked) {
      if (!notifier.alreadyPosted) throw new Error("this notifier can't look up earlier alerts");
      const ts = await notifier.alreadyPosted(row.payload.leadId, row.createdAt);
      if (ts !== null) { await markSent(row.idempotencyKey, ts); return 1; }
      checked = true;
    }
    const { id } = await notifier.hotLead(row.payload);
    posted = true; // if writing it down fails, the next attempt must look before posting
    await markSent(row.idempotencyKey, id);
    return 1;
  } catch (e) {
    await giveBack([row], e, () => !checked || posted || e instanceof UnknownOutcome);
    throw e;
  }
}

/** Appends every waiting sheet row in one request. Returns how many rows it settled. */
export async function appendSheetRows(): Promise<number> {
  if (!(await waiting("sheet"))) return 0;
  const { sheet, sheetPace, lock } = getDeps();
  let release: () => Promise<void>;
  // One appender at a time: simultaneous appends to one sheet can land on the same rows. The lease outlives a request.
  try { release = await lock.acquire([`${config().REDIS_PREFIX}:lock:sheet-append`], { ttlMs: STALE_MS, waitMs: 0 }); } catch (e) { if (e instanceof LockBusy) return 0; throw e; }
  try {
    await sheetPace.take();
    const rows = await take<SheetRow>("sheet", SHEET_ROWS);
    if (!rows.length) return 0;
    let checked = rows.every((r) => r.prev === "queued");
    let todo = rows, appended = false;
    try {
      if (!checked) {
        if (!sheet.leadIds) throw new Error("this sheet can't list its rows");
        const there = await sheet.leadIds();
        const landed = rows.filter((r) => r.prev !== "queued" && there.has(r.payload.leadId));
        for (const r of landed) await markSent(r.idempotencyKey, r.payload.leadId);
        todo = rows.filter((r) => !landed.includes(r));
        checked = true;
      }
      if (todo.length) {
        if (sheet.appendMany) await sheet.appendMany(todo.map((r) => r.payload));
        else throw new Error("this sheet can't append several rows");
        appended = true;
        await db().outbox.updateMany({ where: { idempotencyKey: { in: todo.map((r) => r.idempotencyKey) } }, data: { state: "sent", lastError: null } });
      }
      return rows.length;
    } catch (e) {
      await giveBack(todo, e, (r) => appended || e instanceof UnknownOutcome || (!checked && r.prev !== "queued"));
      throw e;
    }
  } finally {
    await release();
  }
}

/** Runs both loops until stop() is called: again at once while there is work, otherwise a look every second. */
export function startSendLoops(o: { idleMs?: number; onError?: (e: Error) => void } = {}) {
  let running = true;
  const wake = new Set<() => void>();
  const loop = async (send: () => Promise<number>) => {
    let errors = 0;
    while (running) {
      let n = 0;
      try { n = await send(); errors = 0; } catch (e) { errors++; o.onError?.(e as Error); }
      const pause = errors ? Math.min(30_000, 1000 * 2 ** (errors - 1)) : (o.idleMs ?? 1000);
      if (!n && running) await new Promise<void>((r) => { const t = setTimeout(done, pause); function done() { clearTimeout(t); wake.delete(done); r(); } wake.add(done); });
    }
  };
  const all = Promise.all([loop(sendNextAlert), loop(appendSheetRows)]);
  return { stop: async () => { running = false; for (const w of [...wake]) w(); await all; } };
}
