// Starts OpenTelemetry tracing for one process (web or worker). Off unless OTEL_EXPORTER_OTLP_ENDPOINT is set,
// so tests and the public demo pay nothing. Kept apart from the rest of the service so Next's instrumentation
// hook can load it without pulling in Prisma and the queues.
//
// What gets traced: outgoing fetch calls (HubSpot, Slack, Sheets, the LLM, QStash) by the undici instrumentation,
// Next's own request spans in the web app, and the pipeline's spans (telemetry.ts). One lead is one trace: the
// intake stores the trace context on the message row and the worker continues it, whichever queue carried the job.
import { NodeSDK } from "@opentelemetry/sdk-node";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { UndiciInstrumentation } from "@opentelemetry/instrumentation-undici";

let sdk: NodeSDK | undefined;

export function startTracing(serviceName: string): boolean {
  if (sdk || !process.env.OTEL_EXPORTER_OTLP_ENDPOINT) return false;
  sdk = new NodeSDK({
    serviceName: process.env.OTEL_SERVICE_NAME || serviceName,
    traceExporter: new OTLPTraceExporter(), // reads OTEL_EXPORTER_OTLP_ENDPOINT and appends /v1/traces
    instrumentations: [new UndiciInstrumentation()],
  });
  sdk.start();
  return true;
}

export async function stopTracing() {
  await sdk?.shutdown().catch(() => undefined);
  sdk = undefined;
}
