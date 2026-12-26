// Spans and Prometheus metrics. Both are cheap no-ops when nothing reads them: without a tracer provider the
// spans are non-recording, and the metrics are counters in memory until something scrapes /metrics.
import { ROOT_CONTEXT, SpanStatusCode, context, propagation, trace, type Attributes, type Context, type Link } from "@opentelemetry/api";
import { Counter, Gauge, Histogram, Registry, collectDefaultMetrics } from "prom-client";

// ---------- tracing ----------
export const tracer = trace.getTracer("lead-router");

/** The current span as a W3C traceparent header value, or undefined when tracing is off. */
export function currentTraceparent(): string | undefined {
  const carrier: Record<string, string> = {};
  propagation.inject(context.active(), carrier);
  return carrier.traceparent;
}
/** A context whose parent is the given traceparent (from the message row), or the root when there is none. */
export function contextFrom(traceparent: string | null | undefined): Context {
  return traceparent ? propagation.extract(ROOT_CONTEXT, { traceparent }) : ROOT_CONTEXT;
}
export function linkFrom(traceparent: string | null | undefined): Link | null {
  const sc = traceparent ? trace.getSpanContext(contextFrom(traceparent)) : undefined;
  return sc ? { context: sc } : null;
}

/** Runs fn in a span. With `parent`, the span continues that trace (a job picking up where the webhook left off). */
export function withSpan<T>(name: string, attributes: Attributes, fn: () => Promise<T>, o: { parent?: Context; links?: Link[] } = {}): Promise<T> {
  return tracer.startActiveSpan(name, { attributes, links: o.links }, o.parent ?? context.active(), async (span) => {
    try {
      return await fn();
    } catch (e) {
      span.recordException(e as Error);
      span.setStatus({ code: SpanStatusCode.ERROR, message: String((e as Error).message ?? e).slice(0, 200) });
      throw e;
    } finally {
      span.end();
    }
  });
}

// ---------- metrics ----------
export const registry = new Registry();
let defaultsOn = false;
/** Process metrics (CPU, memory, event loop lag), once per process. */
export function collectProcessMetrics() {
  if (defaultsOn) return;
  defaultsOn = true;
  collectDefaultMetrics({ register: registry, prefix: "lr_" });
  zeroKnownSeries();
}

/**
 * A labelled series exists only after its first use, so after a restart Prometheus' first sample would already be
 * (say) 7 and increase() would miss those 7. Creating the known series at 0 when the process starts avoids that.
 */
function zeroKnownSeries() {
  for (const tier of ["hot", "warm", "cold", "spam"]) metrics.leadE2e.zero({ tier });
  for (const step of ["extract", "dedupe", "crm", "notify", "schedule", "sheet"]) {
    for (const result of ["done", "skipped", "failed", "already-done"]) metrics.steps.inc({ step, result }, 0);
  }
  for (const kind of ["not-spam", "unread", "contact", "budget", "released"]) metrics.reviews.inc({ kind }, 0);
  for (const queue of ["process-lead", "send-followup"]) for (const result of ["ok", "error"]) metrics.jobs.inc({ queue, result }, 0);
  for (const status of ["200", "207", "429"]) metrics.hubspotRequests.inc({ status }, 0);
  for (const kind of ["resend", "merged-email", "merged-phone", "merged-fuzzy"]) metrics.duplicates.inc({ kind }, 0);
  for (const outcome of ["sent", "stopped"]) metrics.followups.inc({ outcome }, 0);
  for (const channel of ["form", "whatsapp", "email"]) for (const result of ["queued", "duplicate"]) metrics.intake.inc({ channel, result }, 0);
  metrics.hubspotWaits.inc(0);
}

const r = [registry];
export const metrics = {
  queueLag: new Histogram({ name: "lr_queue_lag_seconds", help: "Time from when a job was due to when a worker started it", labelNames: ["queue"], buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 30, 60], registers: r }),
  leadE2e: new Histogram({ name: "lr_lead_e2e_seconds", help: "From message stored to pipeline finished", labelNames: ["tier"], buckets: [0.25, 0.5, 1, 2, 3, 5, 10, 20, 30, 60, 120, 300], registers: r }),
  steps: new Counter({ name: "lr_steps_total", help: "Pipeline step outcomes", labelNames: ["step", "result"], registers: r }),
  jobs: new Counter({ name: "lr_jobs_total", help: "Jobs finished, by queue and result", labelNames: ["queue", "result"], registers: r }),
  hubspotRequests: new Counter({ name: "lr_hubspot_requests_total", help: "HubSpot API responses by status code", labelNames: ["status"], registers: r }),
  hubspotWaits: new Counter({ name: "lr_hubspot_limiter_waits_total", help: "Times a HubSpot call waited for the shared rate limit", registers: r }),
  llmCalls: new Counter({ name: "lr_llm_calls_total", help: "Messages read by a model, by model", labelNames: ["model"], registers: r }),
  reviews: new Counter({ name: "lr_ai_checks_total", help: "Leads marked for a person because the AI's answer failed a check (or a person released one from spam), by kind", labelNames: ["kind"], registers: r }),
  llmCost: new Counter({ name: "lr_llm_cost_usd_total", help: "Model spend in USD (0: the free tiers and the mock)", registers: r }),
  duplicates: new Counter({ name: "lr_duplicates_caught_total", help: "Duplicates stopped: resend (same message id) or merged (same person, by email, phone or fuzzy name)", labelNames: ["kind"], registers: r }),
  draftsFailed: new Counter({ name: "lr_drafts_failed_total", help: "Leads whose replies no model could write (built-in texts used)", registers: r }),
  followups: new Counter({ name: "lr_followups_total", help: "Follow-up outcomes", labelNames: ["outcome"], registers: r }),
  intake: new Counter({ name: "lr_intake_total", help: "Messages received, by channel and result", labelNames: ["channel", "result"], registers: r }),
};

/**
 * Gauges read at scrape time from Redis and Postgres: queue depth, dead letters, HubSpot's rolling window.
 * Registered only by processes that serve /metrics, with the readers passed in (keeps this file free of I/O).
 */
export function registerLiveGauges(read: {
  queueCounts?: () => Promise<{ queue: string; state: string; n: number }[]>;
  deadLetters: () => Promise<number>;
  hubspotWindow: () => Promise<{ used: number; limit: number }>;
}) {
  if (registry.getSingleMetric("lr_dlq_size")) return;
  new Gauge({
    name: "lr_queue_depth", help: "Jobs per queue and state", labelNames: ["queue", "state"], registers: r,
    async collect() { this.reset(); for (const c of (await read.queueCounts?.().catch(() => [])) ?? []) this.set({ queue: c.queue, state: c.state }, c.n); },
  });
  new Gauge({ name: "lr_dlq_size", help: "Dead-lettered jobs not yet replayed", registers: r, async collect() { this.set(await read.deadLetters().catch(() => NaN)); } });
  const limit = new Gauge({ name: "lr_hubspot_window_limit", help: "HubSpot requests allowed per rolling 10 s (our budget)", registers: r });
  new Gauge({
    name: "lr_hubspot_window_requests", help: "HubSpot requests in the current rolling 10 s window, all workers", registers: r,
    async collect() { const w = await read.hubspotWindow().catch(() => ({ used: NaN, limit: NaN })); this.set(w.used); limit.set(w.limit); },
  });
}

/**
 * Set by the worker process only: the dashboard counts workers with count(lr_worker_up), which doesn't depend on
 * how a cluster's Prometheus names its scrape jobs (compose says "worker", annotation-based Kubernetes scraping
 * usually says "kubernetes-pods").
 */
export function markWorkerProcess() {
  if (registry.getSingleMetric("lr_worker_up")) return;
  new Gauge({ name: "lr_worker_up", help: "1 for each running worker process", registers: [registry] }).set(1);
}
