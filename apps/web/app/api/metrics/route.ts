// Prometheus metrics for this web process. Off unless METRICS=1 (see metrics-http.ts).
import { metricsResponse } from "@lr/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = () => metricsResponse();
