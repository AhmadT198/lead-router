// What a worker does with each job: process-lead runs the pipeline (pipeline.ts), send-followup sends one follow-up.
import type { JobName, Queue } from "@lr/core";
import { db } from "@lr/db";
import { queue as defaultQueue } from "./queue";
import { runLead, type RunResult } from "./pipeline";

export type ProcessLeadResult = RunResult;
export const processLead = (messageId: string): Promise<ProcessLeadResult> => runLead(messageId);

/**
 * A job that used every attempt. When it was the AI that never answered, the lead goes on without it, unread and
 * marked for a person, so nobody waits on a model. Anything else is kept, with the error, for inspection and Replay.
 */
export async function deadLetter(job: { name: string; id?: string; data: unknown; attemptsMade: number }, err: Error): Promise<"continued" | "kept"> {
  const unread = job.name === "process-lead" ? (job.data as { messageId?: string })?.messageId : undefined;
  if (unread && (await db().leadStep.count({ where: { lead: { messageId: unread }, step: "extract", state: "failed" } }))) {
    try {
      await runLead(unread, { withoutAi: true });
      return "continued";
    } catch (e) { err = e as Error; } // something else is down too: keep the job below
  }
  await db().deadLetter.create({
    data: { jobName: job.name, dedupeId: job.id ?? "", payload: job.data as object, error: String(err.message ?? err).slice(0, 2000), attempts: job.attemptsMade },
  });
  const messageId = (job.data as { messageId?: string })?.messageId;
  if (job.name === "process-lead" && messageId) {
    await db().inboundMessage.updateMany({ where: { id: messageId }, data: { status: "failed" } });
  }
  return "kept";
}

/**
 * Replay: sends dead-lettered jobs again, with their original dedupe id, so a replay that races a sweeper or a
 * second click still runs the job once. Safe because every step is idempotent: finished steps are skipped and side
 * effects go through the outbox. `id` replays one; `all` every job not yet replayed.
 */
export async function replayDeadLetters(o: { id?: string; all?: boolean }, q: Queue = defaultQueue()): Promise<string[]> {
  if (!o.id && !o.all) throw new Error("say which dead letter to replay (an id), or all");
  const rows = await db().deadLetter.findMany({ where: { replayedAt: null, ...(o.id ? { id: o.id } : {}) }, orderBy: { failedAt: "asc" } });
  for (const d of rows) {
    const p = d.payload as { messageId?: string; followupId?: string };
    if (d.jobName === "process-lead" && p.messageId) {
      await db().inboundMessage.updateMany({ where: { id: p.messageId, status: "failed" }, data: { status: "queued" } });
    }
    const dedupeId = d.dedupeId || p.messageId || (p.followupId ? `followup-${p.followupId}` : "");
    if (!dedupeId) throw new Error(`dead letter ${d.id} has no job id to replay with`);
    await q.enqueue(d.jobName as JobName, p, { dedupeId, redelivery: true });
    await db().deadLetter.update({ where: { id: d.id }, data: { replayedAt: new Date() } });
  }
  return rows.map((r) => r.id);
}
