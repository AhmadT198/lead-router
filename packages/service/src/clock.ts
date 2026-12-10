// The sandbox clock: real time plus the sandbox's offset. "Skip ahead 2 days" in the demo moves the offset, so a
// visitor sees day-2 and day-5 follow-ups without waiting. Outside the demo (sandbox "") the offset is 0.
import type { Clock } from "@lr/core";
import { db } from "@lr/db";

export async function offsetMs(sandboxId: string): Promise<number> {
  if (!sandboxId) return 0;
  const s = await db().sandbox.findUnique({ where: { id: sandboxId }, select: { clockOffsetMs: true } });
  return Number(s?.clockOffsetMs ?? 0);
}

export async function clockFor(sandboxId: string): Promise<Clock> {
  const off = await offsetMs(sandboxId);
  return { now: () => new Date(Date.now() + off) };
}

/** Moves a sandbox's clock forward; returns the new virtual time. */
export async function advanceClock(tenantId: string, sandboxId: string, ms: number): Promise<Date> {
  if (!sandboxId) throw new Error("only a sandbox's clock can move");
  const s = await db().sandbox.upsert({
    where: { id: sandboxId },
    create: { id: sandboxId, tenantId, clockOffsetMs: BigInt(ms) },
    update: { clockOffsetMs: { increment: BigInt(ms) }, lastSeenAt: new Date() },
  });
  return new Date(Date.now() + Number(s.clockOffsetMs));
}
