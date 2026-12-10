// What a worker does with each job: process-lead runs the pipeline (pipeline.ts), send-followup sends one follow-up.
import { db } from "@lr/db";
import { runLead, type RunResult } from "./pipeline";

export type ProcessLeadResult = RunResult;
export const processLead = (messageId: string): Promise<ProcessLeadResult> => runLead(messageId);

/** A job that used every attempt: keep it, with the error, for inspection and Replay. */
export async function deadLetter(job: { name: string; id?: string; data: unknown; attemptsMade: number }, err: Error) {
  await db().deadLetter.create({
    data: { jobName: job.name, dedupeId: job.id ?? "", payload: job.data as object, error: String(err.message ?? err).slice(0, 2000), attempts: job.attemptsMade },
  });
  const messageId = (job.data as { messageId?: string })?.messageId;
  if (job.name === "process-lead" && messageId) {
    await db().inboundMessage.updateMany({ where: { id: messageId }, data: { status: "failed" } });
  }
}
