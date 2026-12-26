// Milestone 6: one lead is one trace, from the webhook to HubSpot, although a queue sits in the middle.
// The intake stores the trace context on the message row; the worker's "process lead" span continues it, and the
// CRM batch joins the oldest lead's trace. Spans are collected in memory; the HTTP calls go to the mock server.
import { afterAll, beforeAll, expect, it } from "vitest";
import { NodeSDK } from "@opentelemetry/sdk-node";
import { UndiciInstrumentation } from "@opentelemetry/instrumentation-undici";
import { InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace";
import type { InboundMessage, LeadExtraction, Queue } from "@lr/core";
import { closeDb, db } from "@lr/db";
import { closeDeps, closeQueue, defaultTenant, intake, registry, runLead, setDeps, syncCrmBatch, withSpan } from "../src";

const spans = new InMemorySpanExporter();
const sdk = new NodeSDK({ serviceName: "test", spanProcessors: [new SimpleSpanProcessor({ exporter: spans })], instrumentations: [new UndiciInstrumentation()] });
const sandbox = `t-tr-${Date.now().toString(36)}`;
const hot: LeadExtraction = {
  name: "Ines Varga", company: "Varga Physio", email: null, phone: null, need: "A booking site", budget: { amount: 5000, currency: "EUR" },
  timeline: "this month", urgency: "high", language: "en", score: 90, reason: "test", suggestedReply: "Thanks!", isSpam: false,
};
const noQueue: Queue = { enqueue: async () => undefined };

beforeAll(async () => {
  sdk.start();
  setDeps({ llm: { extract: async () => ({ value: hot, model: "test:fixed" }) } });
  while (await syncCrmBatch()); // send any CRM rows other tests left queued, so the batch below holds only ours
  spans.reset(); // and forget the spans that made
});
afterAll(async () => {
  await db().contact.deleteMany({ where: { sandboxId: sandbox } });
  await db().inboundMessage.deleteMany({ where: { sandboxId: sandbox } });
  await db().outbox.deleteMany({ where: { sandboxId: sandbox } });
  await closeDeps();
  await closeQueue();
  await closeDb();
  await sdk.shutdown();
});

it("webhook, queue, pipeline steps and the HubSpot calls share one trace", async () => {
  const tenantId = (await defaultTenant()).id;
  const msg: InboundMessage = {
    channel: "form", externalId: `${sandbox}-1`, body: `trace test ${sandbox}`, receivedAt: new Date().toISOString(),
    from: { name: "Ines Varga", email: `ines.${sandbox}@varga-physio.example.com` },
  };
  // Stands in for Next's request span around the route handler.
  const [r] = await withSpan("POST /api/intake/form", {}, () => intake([msg], { tenantId, sandboxId: sandbox }, noQueue));
  // The request is over; what follows runs as the worker would, outside any active span.
  await runLead(r!.messageId!);
  expect(await syncCrmBatch()).toBe(1);

  const all = spans.getFinishedSpans();
  const byName = (n: string) => all.filter((s) => s.name === n);
  const root = byName("POST /api/intake/form")[0]!;
  const traceId = root.spanContext().traceId;
  const lead = byName("process lead")[0]!;
  expect(lead.spanContext().traceId).toBe(traceId);
  expect(lead.parentSpanContext?.spanId).toBe(byName("intake")[0]!.spanContext().spanId);
  for (const s of ["step extract", "step dedupe", "step crm", "step notify", "step schedule", "step sheet", "crm batch"]) {
    expect(byName(s).map((x) => x.spanContext().traceId), s).toEqual([traceId]);
  }
  // The outgoing HTTP calls (undici): HubSpot's three batch requests and the Slack post, all in the same trace.
  const http = all.filter((s) => String(s.attributes["url.full"] ?? "").includes("/hubspot/crm/"));
  expect(http.length).toBe(3);
  expect(new Set(http.map((s) => s.spanContext().traceId))).toEqual(new Set([traceId]));
  expect(all.some((s) => String(s.attributes["url.full"] ?? "").includes("chat.postMessage") && s.spanContext().traceId === traceId)).toBe(true);

  // And the metrics saw the same lead.
  const text = await registry.metrics();
  expect(text).toMatch(/lr_steps_total\{step="crm",result="done"\} [1-9]/);
  expect(text).toMatch(/lr_lead_e2e_seconds_count\{tier="hot"\} [1-9]/);
  expect(text).toMatch(/lr_hubspot_requests_total\{status="200"\} [1-9]/);
});
