// Serving the metrics: the worker runs a small HTTP server (METRICS_PORT, default 9464); the web app answers
// /api/metrics when METRICS=1. Both read the live gauges (queue depth, dead letters, HubSpot window) at scrape time.
import { createServer, type Server } from "node:http";
import { BullMqQueue } from "@lr/adapters";
import { db } from "@lr/db";
import { config } from "./config";
import { getDeps } from "./deps";
import { queue } from "./queue";
import { collectProcessMetrics, registerLiveGauges, registry } from "./telemetry";

function setup() {
  collectProcessMetrics();
  registerLiveGauges({
    queueCounts: async () => { const q = queue(); return q instanceof BullMqQueue ? q.counts(["process-lead", "send-followup"]) : []; },
    deadLetters: () => db().deadLetter.count({ where: { replayedAt: null } }),
    hubspotWindow: async () => ({ used: await getDeps().hubspotLimiter.used(), limit: config().HUBSPOT_REQUESTS_PER_10S }),
  });
}

/** For the web route. */
export async function metricsResponse(): Promise<Response> {
  if (config().METRICS !== "1") return new Response("metrics are off (METRICS=1 turns them on)\n", { status: 404 });
  setup();
  return new Response(await registry.metrics(), { headers: { "content-type": registry.contentType } });
}

/** For the worker. Port 0 means off. A port already taken (a second local worker) only logs. */
export function startMetricsServer(port: number): Server | null {
  if (!port) return null;
  setup();
  const s = createServer((req, res) => {
    if (req.url !== "/metrics") { res.writeHead(404).end(); return; }
    registry.metrics().then(
      (body) => res.writeHead(200, { "content-type": registry.contentType }).end(body),
      (e) => res.writeHead(500).end(String((e as Error).message)),
    );
  });
  s.on("error", (e) => console.error(`metrics server on :${port}: ${(e as Error).message}`));
  s.listen(port);
  return s;
}
