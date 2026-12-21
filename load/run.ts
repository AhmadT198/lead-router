// One load run, start to finish: reset the mocks, generate the requests, start N workers in Docker, replay with
// k6, optionally kill a worker mid-run, then verify. Needs the web app on :3000 (ALLOW_SANDBOX_HEADER=1), the
// mocks on :4010, and `pnpm infra:up`.
//
//   tsx load/run.ts --workers 4 --rate 100 --people 847 --resends 61 --cross 92 [--kill-after 5] [--label burst]
//
// The kill is `docker kill` (SIGKILL) of one worker container, by id: no graceful shutdown, jobs mid-flight.
import { execFileSync, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";

const { values: a } = parseArgs({
  options: {
    workers: { type: "string", default: "1" }, rate: { type: "string", default: "100" }, people: { type: "string", default: "847" },
    resends: { type: "string", default: "61" }, cross: { type: "string", default: "92" }, "kill-after": { type: "string" },
    label: { type: "string" }, "llm-latency": { type: "string", default: "300,800" }, timeout: { type: "string", default: "900" },
  },
});
const MOCKS = process.env.MOCK_BASE_URL ?? "http://localhost:4010";
const BASE = process.env.LOAD_BASE_URL ?? "http://localhost:3000";
const workers = Number(a.workers);
const run = `l${Date.now().toString(36)}`;
const label = a.label ?? `${workers} worker(s), ${a.rate}/s${a["kill-after"] ? `, kill at ${a["kill-after"]} s` : ""}`;
const compose = ["compose", "-f", "infra/docker-compose.yml", "--env-file", ".env", "--profile", "load"];
const sh = (cmd: string, args: string[]) => execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }).trim();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const post = (path: string, body: object) => fetch(`${MOCKS}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const exit = (child: ReturnType<typeof spawn>) => new Promise<number>((r) => child.on("exit", (c) => r(c ?? 1)));

console.log(`== ${run}: ${label}`);
if (!(await fetch(`${BASE}/api/health`).then((r) => r.ok).catch(() => false))) throw new Error(`web app not answering at ${BASE}`);
await post("/_reset", {});
await post("/_faults", { llmLatencyMs: a["llm-latency"]!.split(",").map(Number) });

sh("npx", ["tsx", "--env-file=.env", "load/gen.ts", "--run", run, "--people", a.people!, "--resends", a.resends!, "--cross", a.cross!]);
const expected = JSON.parse(readFileSync(`load/out/${run}/expected.json`, "utf8"));
console.log(`generated ${expected.requests} requests: ${expected.uniqueMessages} unique messages from ${expected.contacts} people`);

sh("docker", [...compose, "up", "-d", "--no-build", "--scale", `worker=${workers}`, "worker"]);
const ids = () => sh("docker", [...compose, "ps", "-q", "worker"]).split("\n").filter(Boolean);
for (let i = 0; ; i++) {
  const up = ids().filter((id) => sh("docker", ["logs", id]).includes(" up: "));
  if (up.length >= workers) break;
  if (i > 60) throw new Error(`only ${up.length} of ${workers} workers came up`);
  await sleep(500);
}
console.log(`${workers} worker(s) up`);

const k6 = spawn("docker", [
  "run", "--rm", "--network", "host", "--user", `${process.getuid?.() ?? 1000}`, "-v", `${process.cwd()}/load:/load`, "grafana/k6:1.5.0",
  "run", "--quiet", "-e", `FILE=/load/out/${run}/requests.json`, "-e", `RATE=${a.rate}`, "-e", `BASE=${BASE}`, "/load/k6/replay.js",
], { stdio: ["ignore", "inherit", "inherit"] });

let killed: string | null = null;
if (a["kill-after"]) {
  await sleep(Number(a["kill-after"]) * 1000);
  killed = ids()[0] ?? null;
  if (!killed) throw new Error("no worker to kill");
  sh("docker", ["kill", killed]); // SIGKILL by container id: the worker gets no chance to finish anything
  console.log(`killed worker ${killed.slice(0, 12)} at ${a["kill-after"]} s`);
}
const k6Code = await exit(k6);
if (k6Code !== 0) console.log(`k6 exited ${k6Code} (a threshold failed: some intake requests were not answered 200)`);

const verify = spawn("npx", ["tsx", "--env-file=.env", "load/verify.ts", "--run", run, "--timeout", a.timeout!, "--label", label + (killed ? ` (killed ${killed.slice(0, 12)})` : "")], { stdio: "inherit" });
const code = await exit(verify);
// Stop the load workers: left running, they keep taking the local app's jobs with the .env settings.
sh("docker", [...compose, "stop", "worker"]);
process.exit(code || k6Code);
