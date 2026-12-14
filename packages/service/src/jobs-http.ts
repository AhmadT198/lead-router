// QStash's side of the queue: it POSTs each job to /api/jobs/<name>. The route checks the signature, runs the same
// handler a BullMQ worker would, and answers 2xx (done) or 5xx (QStash retries). On the last retry the job goes to
// the dead-letter table first, as with BullMQ.
import { timingSafeEqual } from "node:crypto";
import { verifyQStash } from "@lr/adapters";
import { config } from "./config";
import { sendFollowup } from "./followups";
import { deadLetter, processLead } from "./jobs";
import { queue } from "./queue";
import { cleanupSandboxes } from "./demo-api";
import { sweepFollowups, sweepStuck } from "./sweep";
import { metrics } from "./telemetry";

const handlers: Record<string, (p: Record<string, unknown>) => Promise<unknown>> = {
  "process-lead": (p) => processLead(String(p.messageId)),
  "send-followup": (p) => sendFollowup(String(p.followupId)),
};
const json = (status: number, body: unknown) => Response.json(body, { status });

export async function jobPost(req: Request, name: string): Promise<Response> {
  const handler = handlers[name];
  if (!handler) return json(404, { ok: false, error: "no such job" });
  const raw = await req.text();
  const c = config();
  // QStash signs the URL it was asked to call; behind proxies and Docker req.url differs, so use our own.
  const ok = await verifyQStash({ current: c.QSTASH_CURRENT_SIGNING_KEY, next: c.QSTASH_NEXT_SIGNING_KEY }, req.headers.get("upstash-signature"), raw, `${c.PUBLIC_BASE_URL}/api/jobs/${name}`);
  if (!ok) return json(401, { ok: false, error: "bad signature" });
  let payload: Record<string, unknown>;
  try { payload = JSON.parse(raw) as Record<string, unknown>; } catch { return json(400, { ok: false, error: "not JSON" }); }
  const retried = Number(req.headers.get("upstash-retried") ?? 0);
  try {
    const result = await handler(payload);
    metrics.jobs.inc({ queue: name, result: "ok" });
    return json(200, { ok: true, result });
  } catch (e) {
    metrics.jobs.inc({ queue: name, result: "error" });
    const err = e instanceof Error ? e : new Error(String(e));
    if (retried >= c.QSTASH_RETRIES) {
      // dedupeId as BullMQ records it (the job's own id), so a replay re-sends with the same key.
      const id = String(payload.messageId ?? (payload.followupId ? `followup-${payload.followupId}` : ""));
      await deadLetter({ name, id, data: payload, attemptsMade: retried + 1 }, err).catch(() => undefined);
    }
    return json(500, { ok: false, error: err.message.slice(0, 300) });
  }
}

const bearer = (req: Request, secret: string) => {
  const got = req.headers.get("authorization") ?? "";
  const want = `Bearer ${secret}`;
  return !!secret && got.length === want.length && timingSafeEqual(Buffer.from(got), Buffer.from(want));
};
export const cronAuthorized = (req: Request) => bearer(req, config().CRON_SECRET);

/** The sweeper as an endpoint, for deployments without a worker (called by a scheduler with CRON_SECRET). */
export async function sweepPost(req: Request): Promise<Response> {
  if (!cronAuthorized(req)) return json(401, { ok: false, error: "unauthorized" });
  const requeued = await sweepStuck(queue());
  const followups = await sweepFollowups();
  return json(200, { ok: true, requeued, followups: followups.length });
}

/**
 * The nightly Vercel cron (a GET with CRON_SECRET as a bearer token): removes demo boards idle for a day, then runs
 * the sweeper too, since Vercel's free plan runs crons once a day.
 */
export async function cleanupGet(req: Request): Promise<Response> {
  if (!cronAuthorized(req)) return json(401, { ok: false, error: "unauthorized" });
  const removed = await cleanupSandboxes();
  const requeued = await sweepStuck(queue());
  const followups = await sweepFollowups();
  return json(200, { ok: true, removed, requeued, followups: followups.length });
}
