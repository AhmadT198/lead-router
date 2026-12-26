// The worker process: pulls jobs from Redis and runs them. Run as many copies as you like; BullMQ shares the work.
import { startTracing, stopTracing } from "@lr/service/tracing";
import { startWorker, type Handler } from "@lr/adapters";
import { closeDb } from "@lr/db";
import {
  closeDeps, closeQueue, config, deadLetter, markWorkerProcess, metrics, processLead, queue, sendFollowup, startCrmBatcher, startMetricsServer, startSendLoops, sweepFollowups, sweepStuck,
} from "@lr/service";

const tracing = startTracing("lead-router-worker");
const c = config();
const base = { redisUrl: c.REDIS_URL, prefix: c.REDIS_PREFIX, attempts: c.JOB_ATTEMPTS, concurrency: c.WORKER_CONCURRENCY, onFinalFailure: deadLetter };

/** Records how long the job waited past its due time, and how it ended. */
const measured = (name: string, fn: Handler): Handler => async (p, job) => {
  const due = job.timestamp + (job.opts.delay ?? 0);
  metrics.queueLag.observe({ queue: name }, Math.max(0, (job.processedOn ?? Date.now()) - due) / 1000);
  try {
    const r = await fn(p, job);
    metrics.jobs.inc({ queue: name, result: "ok" });
    return r;
  } catch (e) {
    metrics.jobs.inc({ queue: name, result: "error" });
    throw e;
  }
};
const workers = [
  startWorker("process-lead", measured("process-lead", async (p) => processLead(String(p.messageId))), base),
  startWorker("send-followup", measured("send-followup", async (p) => sendFollowup(String(p.followupId))), base),
];
// HubSpot sync in batches of up to 100 (CRM_SYNC=batch). Every worker runs one; SKIP LOCKED shares the rows.
const batcher = c.CRM_SYNC === "batch" ? startCrmBatcher({ onError: (e) => console.error("crm-batch:", e.message) }) : null;
// Slack alerts and sheet rows at the pace those services accept (SLACK_SHEET_SYNC=batch).
const sendLoops = c.SLACK_SHEET_SYNC === "batch" ? startSendLoops({ onError: (e) => console.error("send-loops:", e.message) }) : null;
// Every minute, re-queue messages that were stored but never (or no longer) queued. See sweep.ts.
const sweeper = setInterval(() => {
  sweepStuck(queue()).then((n) => { if (n) console.log(`sweeper: re-queued ${n} stuck message(s)`); }).catch((e) => console.error("sweeper:", e.message));
  sweepFollowups().then((r) => { if (r.length) console.log(`sweeper: sent ${r.length} overdue follow-up(s)`); }).catch((e) => console.error("sweeper:", e.message));
}, 60_000);
markWorkerProcess();
const metricsServer = startMetricsServer(c.METRICS_PORT);
console.log(`worker ${process.pid} up: ${workers.length} queue(s), concurrency ${c.WORKER_CONCURRENCY}` +
  `${metricsServer ? `, metrics :${c.METRICS_PORT}` : ""}${tracing ? ", tracing on" : ""}`);

let stopping = false;
async function stop(signal: string) {
  if (stopping) return;
  stopping = true;
  clearInterval(sweeper);
  console.log(`worker ${process.pid}: ${signal}, finishing current jobs`);
  await Promise.all(workers.map((w) => w.close())); // waits for jobs in progress
  await batcher?.stop();
  await sendLoops?.stop();
  metricsServer?.close();
  await closeQueue();
  await closeDeps();
  await closeDb();
  await stopTracing(); // flushes the last spans
  process.exit(0);
}
process.on("SIGTERM", () => void stop("SIGTERM"));
process.on("SIGINT", () => void stop("SIGINT"));
