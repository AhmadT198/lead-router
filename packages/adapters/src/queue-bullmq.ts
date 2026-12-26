// The scale-out queue: BullMQ on Redis. Workers on any number of machines pull from the same queues.
//   - jobId = dedupeId: adding the same job twice keeps one (idempotent enqueue)
//   - attempts with exponential backoff; the last failure goes to the dead-letter table (see the worker)
//   - a worker that dies mid-job: its lock expires (lockDuration) and another worker takes the job (stalled check)
import { Queue as BullQueue, Worker, type Job, type ConnectionOptions } from "bullmq";
import { Redis } from "ioredis";
import type { EnqueueOptions, JobName, Queue } from "@lr/core";

export type BullOptions = { redisUrl: string; prefix: string; attempts: number };

/** BullMQ needs maxRetriesPerRequest: null on worker connections (blocking commands). */
export function redisConnection(url: string): Redis {
  return new Redis(url, { maxRetriesPerRequest: null, enableReadyCheck: true });
}

export class BullMqQueue implements Queue {
  private queues = new Map<JobName, BullQueue>();
  private connection: Redis;
  constructor(private opts: BullOptions) {
    this.connection = redisConnection(opts.redisUrl);
  }
  queue(name: JobName): BullQueue {
    let q = this.queues.get(name);
    if (!q) {
      q = new BullQueue(name, {
        connection: this.connection as ConnectionOptions,
        prefix: `${this.opts.prefix}:bull`,
        defaultJobOptions: {
          attempts: this.opts.attempts,
          backoff: { type: "exponential", delay: 2000 },
          removeOnComplete: { age: 24 * 3600, count: 10_000 },
          removeOnFail: { age: 7 * 24 * 3600 },
        },
      });
      this.queues.set(name, q);
    }
    return q;
  }
  async enqueue<T extends object>(name: JobName, payload: T, opts: EnqueueOptions): Promise<void> {
    // A redelivery (sweeper, Replay) must run even if a job with this id already finished or failed: BullMQ keeps
    // those for a while and would ignore the add. A job still waiting or running is left alone (the add is a no-op).
    if (opts.redelivery) {
      const old = await this.queue(name).getJob(opts.dedupeId);
      if (old && ["completed", "failed"].includes(await old.getState())) await old.remove();
    }
    await this.queue(name).add(name, payload, { jobId: opts.dedupeId, delay: opts.delayMs && opts.delayMs > 0 ? opts.delayMs : undefined });
  }
  /** Jobs per state, for the queue-depth gauge. */
  async counts(names: JobName[]): Promise<{ queue: string; state: string; n: number }[]> {
    const out: { queue: string; state: string; n: number }[] = [];
    for (const name of names) {
      const c = await this.queue(name).getJobCounts("waiting", "active", "delayed", "failed", "prioritized");
      for (const [state, n] of Object.entries(c)) out.push({ queue: name, state, n });
    }
    return out;
  }
  async close() {
    await Promise.all([...this.queues.values()].map((q) => q.close()));
    await this.connection.quit();
  }
}

export type Handler = (payload: Record<string, unknown>, job: Job) => Promise<unknown>;
export type FinalFailure = (job: Job, err: Error) => Promise<unknown>;

/** Starts a worker for one queue. `onFinalFailure` runs once a job has used all its attempts. */
export function startWorker(name: JobName, handler: Handler, o: BullOptions & { concurrency: number; onFinalFailure: FinalFailure; lockDurationMs?: number }): Worker {
  const w = new Worker(name, (job) => handler(job.data as Record<string, unknown>, job), {
    connection: redisConnection(o.redisUrl) as ConnectionOptions,
    prefix: `${o.prefix}:bull`,
    concurrency: o.concurrency,
    lockDuration: o.lockDurationMs ?? 15_000,
    stalledInterval: Math.min(10_000, o.lockDurationMs ?? 15_000),
    maxStalledCount: 2,
  });
  w.on("failed", (job, err) => {
    if (job && job.attemptsMade >= (job.opts.attempts ?? 1)) void o.onFinalFailure(job, err).catch(() => undefined);
  });
  return w;
}
