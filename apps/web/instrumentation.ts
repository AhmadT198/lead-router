// Next calls register() once per server process, before any request. Tracing starts only if
// OTEL_EXPORTER_OTLP_ENDPOINT is set; Next then adds its own request spans to the same traces.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { startTracing } = await import("@lr/service/tracing");
  startTracing("lead-router-web");
  // Create the metric series at 0 now, not at the first scrape, so increase() counts messages that came before it.
  if (process.env.METRICS === "1") (await import("@lr/service")).collectProcessMetrics();
}
