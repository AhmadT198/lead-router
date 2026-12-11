import type { Metadata } from "next";

export const metadata: Metadata = { title: "Load tests" };

// From load/results.md: one `pnpm load:all` run on 2026-12-10, one development machine. Counts come from the database.
const RUNS = [
  { run: "Throughput, 1 worker", load: "50/s for 60 s", requests: "3,000", intake: "7.9 ms", p50: "64.0 s", p95: "122.6 s", done: "189.9 s", hubspot: "540", peak: "30" },
  { run: "Throughput, 2 workers", load: "50/s for 60 s", requests: "3,000", intake: "8.8 ms", p50: "20.8 s", p95: "40.7 s", done: "102.9 s", hubspot: "489", peak: "57" },
  { run: "Throughput, 4 workers", load: "50/s for 60 s", requests: "3,000", intake: "7.5 ms", p50: "0.64 s", p95: "0.86 s", done: "60.7 s", hubspot: "543", peak: "91" },
  { run: "Burst, 4 workers", load: "1,000 in 10 s", requests: "1,000", intake: "23.3 ms", p50: "2.97 s", p95: "5.04 s", done: "15.2 s", hubspot: "138", peak: "91" },
  { run: "Burst, one worker killed at 5 s", load: "1,000 in 10 s", requests: "1,000", intake: "25.6 ms", p50: "3.96 s", p95: "7.94 s", done: "26.3 s", hubspot: "138", peak: "81" },
];

export default function Scale() {
  return (
    <div className="max-w-[1000px]">
      <h1 className="text-[1.875rem] font-semibold leading-tight tracking-[-0.02em]">Load tests: 1,000 leads, a worker killed, nothing lost</h1>
      <p className="mt-3 text-base leading-relaxed text-muted">
        Five runs with k6 against the production edition on one development machine, on 10 December 2026. Every run passed all
        checks: 0 lost, 0 duplicated, 0 HubSpot 429s, 0 dead letters, and one day-0 follow-up per contact, never two.
      </p>

      <h2 className="mt-10 text-xl font-semibold">Results</h2>
      <div className="mt-3 overflow-x-auto rounded-panel border border-line" tabIndex={0} role="region" aria-label="Results table, scrolls sideways on small screens">
        <table className="tabular w-full min-w-[760px] border-collapse bg-surface text-sm">
          <caption className="sr-only">Load test results by run</caption>
          <thead className="bg-surface-2 text-left text-xs text-muted">
            <tr>
              <th scope="col" className="px-3 py-2 font-medium">Run</th>
              <th scope="col" className="px-3 py-2 font-medium">Traffic</th>
              <th scope="col" className="px-3 py-2 text-right font-medium">Intake p95</th>
              <th scope="col" className="px-3 py-2 text-right font-medium">Lead time p50 / p95</th>
              <th scope="col" className="px-3 py-2 text-right font-medium">All done after</th>
              <th scope="col" className="px-3 py-2 text-right font-medium">HubSpot requests (peak per 10 s)</th>
            </tr>
          </thead>
          <tbody>
            {RUNS.map((r, i) => (
              <tr key={r.run} className={`border-t border-line ${i === RUNS.length - 1 ? "font-medium" : ""}`}>
                <th scope="row" className="px-3 py-2 text-left font-medium">{r.run}</th>
                <td className="px-3 py-2 text-muted">{r.load}</td>
                <td className="px-3 py-2 text-right">{r.intake}</td>
                <td className="px-3 py-2 text-right">{r.p50} / {r.p95}</td>
                <td className="px-3 py-2 text-right">{r.done}</td>
                <td className="px-3 py-2 text-right">{r.hubspot} ({r.peak})</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-muted">
        <li><strong className="font-medium text-text">Lead time</strong> runs from the message being stored to the pipeline finishing.</li>
        <li>Each burst is 850 people, 75 of them writing again on a second channel, plus 75 exact re-sends. It must end with 925 messages and 850 contacts.</li>
        <li>HubSpot allows 100 requests per rolling 10 s. The workers share a budget of 90 in Redis.</li>
      </ul>

      <h2 className="mt-10 text-xl font-semibold">What the numbers say</h2>
      <ul className="mt-3 list-disc space-y-2 pl-5 text-base leading-relaxed">
        <li>Workers scale until they keep up with traffic. One finishes about 16 leads a second, two about 29, and four keep pace with 50 a second with lead times under one second.</li>
        <li>Intake stays fast whatever the workers do. The webhook only stores the message and queues a job, so its p95 stayed between 8 and 26 ms while thousands of jobs waited.</li>
        <li>HubSpot is the next limit. At 50 leads a second the sync reached its budget; leads kept finishing, and the CRM batches grew (up to 100 contacts in 3 requests) instead of crossing the limit.</li>
        <li>The killed worker got SIGKILL mid-burst, with 10 leads waiting on the model. Their job locks expired after 15 s, the other workers took them over and skipped any step already finished. The run ended with the same counts as the one without a kill, 11 s later.</li>
      </ul>

      <h2 className="mt-10 text-xl font-semibold">The dashboard during the run</h2>
      <figure className="mt-3">
        <img src="/img/grafana-load.png" width={1719} height={738} alt="Grafana dashboard during the load tests: 11 thousand leads processed, 304 duplicates caught, HubSpot peak 90 per 10 seconds, 0 HubSpot 429s, 0 dead letters, 4 peak workers, and charts of leads per second by tier and messages received per second." className="h-auto w-full rounded-panel border border-line" />
        <figcaption className="mt-2 text-sm text-muted">Grafana, local time (UTC+2). Its stat panels are Prometheus estimates; the table&apos;s counts come from the database.</figcaption>
      </figure>

      <h2 className="mt-10 text-xl font-semibold">How it was run</h2>
      <p className="mt-3 text-base leading-relaxed text-muted">
        The model and HubSpot were the mock server. The mock model answers after 300 to 800 ms, about what a hosted model takes, and the
        mock HubSpot enforces the real limit with 429s above it. Postgres 17, Redis 7 and the workers ran in Docker on the same machine.
        Not covered: the real HubSpot and a real model, more than 4 workers, more than one web process, and the QStash backend under load.
        Scripts and the full write-up are in <a className="text-accent-text underline" href="https://github.com/AhmadT198/lead-router/tree/main/load">load/</a> on GitHub.
      </p>
    </div>
  );
}
