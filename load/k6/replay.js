// Posts a generated run (load/gen.ts) at a constant arrival rate: request i goes out at i / RATE seconds,
// whatever the server's speed, so a slow intake shows up as latency, not as a slower test.
//   k6 run -e FILE=/load/out/<run>/requests.json -e RATE=100 -e BASE=http://localhost:3000 replay.js
import http from "k6/http";
import exec from "k6/execution";
import { check } from "k6";
import { SharedArray } from "k6/data";

const reqs = new SharedArray("requests", () => JSON.parse(open(__ENV.FILE)));
const RATE = Number(__ENV.RATE || 100);
const BASE = __ENV.BASE || "http://localhost:3000";

export const options = {
  scenarios: {
    replay: {
      executor: "constant-arrival-rate", rate: RATE, timeUnit: "1s",
      duration: `${Math.ceil(reqs.length / RATE)}s`, preAllocatedVUs: Math.min(200, RATE), maxVUs: 400,
    },
  },
  thresholds: { checks: ["rate==1"], http_req_failed: ["rate==0"] },
  summaryTrendStats: ["avg", "med", "p(95)", "p(99)", "max"],
};

export default function () {
  const i = exec.scenario.iterationInTest;
  if (i >= reqs.length) return;
  const r = reqs[i];
  const res = http.post(`${BASE}${r.path}`, r.body, { headers: r.headers, tags: { channel: r.path.split("/").pop() } });
  check(res, { "answered 200": (x) => x.status === 200 });
}

export function handleSummary(data) {
  const d = data.metrics.http_req_duration.values;
  const out = { requests: data.metrics.http_reqs.values.count, failed: data.metrics.http_req_failed.values.passes,
    p50ms: d.med, p95ms: d["p(95)"], p99ms: d["p(99)"], maxms: d.max };
  return { stdout: JSON.stringify(out) + "\n", [`${__ENV.FILE.replace(/requests\.json$/, "")}k6-summary.json`]: JSON.stringify(out, null, 2) };
}
