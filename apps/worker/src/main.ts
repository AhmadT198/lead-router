// The worker process: pulls jobs from Redis and runs them. Run as many copies as you like; BullMQ shares the work.
import { startWorker } from "@lr/adapters";
import { closeDb } from "@lr/db";
import { closeDeps, closeQueue, config, deadLetter, processLead, queue, sendFollowup, startCrmBatcher, sweepFollowups, sweepStuck } from "@lr/service";

const c = config();
const base = { redisUrl: c.REDIS_URL, prefix: c.REDIS_PREFIX, attempts: c.JOB_ATTEMPTS, concurrency: c.WORKER_CONCURRENCY, onFinalFailure: deadLetter };
const workers = [
  startWorker("process-lead", async (p) => processLead(String(p.messageId)), base),
  startWorker("send-followup", async (p) => sendFollowup(String(p.followupId)), base),
];
// HubSpot sync in batches of up to 100 (CRM_SYNC=batch). Every worker runs one; SKIP LOCKED shares the rows.
const batcher = c.CRM_SYNC === "batch" ? startCrmBatcher({ onError: (e) => console.error("crm-batch:", e.message) }) : null;
// Every minute, re-queue messages that were stored but never (or no longer) queued. See sweep.ts.
const sweeper = setInterval(() => {
  sweepStuck(queue()).then((n) => { if (n) console.log(`sweeper: re-queued ${n} stuck message(s)`); }).catch((e) => console.error("sweeper:", e.message));
  sweepFollowups().then((r) => { if (r.length) console.log(`sweeper: sent ${r.length} overdue follow-up(s)`); }).catch((e) => console.error("sweeper:", e.message));
}, 60_000);
console.log(`worker ${process.pid} up: ${workers.length} queue(s), concurrency ${c.WORKER_CONCURRENCY}`);

let stopping = false;
async function stop(signal: string) {
  if (stopping) return;
  stopping = true;
  clearInterval(sweeper);
  console.log(`worker ${process.pid}: ${signal}, finishing current jobs`);
  await Promise.all(workers.map((w) => w.close())); // waits for jobs in progress
  await batcher?.stop();
  await closeQueue();
  await closeDeps();
  await closeDb();
  process.exit(0);
}
process.on("SIGTERM", () => void stop("SIGTERM"));
process.on("SIGINT", () => void stop("SIGINT"));
