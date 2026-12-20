// The measured facts the site leads with, in one place so the home page and /scale can't disagree.
// Sources: load/results.md (one `pnpm load:all` run, 2026-12-10) and n8n/WHEN-TO-MOVE-OFF-N8N.md (race, 2026-12-11).
// Measured locally with the model and HubSpot mocked; the live site runs in record mode on QStash.
// Token use comes from the live model itself: `pnpm record:ai` stores what the provider reported for each sample read.
import recordings from "../../../../fixtures/recordings/extract.json" with { type: "json" };

export const MEASURED_ON = "10 Dec 2026";
export const RACE_ON = "11 Dec 2026";

export const RUNS = [
  { run: "Throughput, 1 worker", load: "50/s for 60 s", requests: 3000, intake: "7.9 ms", p50: "64.0 s", p95: "122.6 s", done: "189.9 s", hubspot: 540, peak: 30 },
  { run: "Throughput, 2 workers", load: "50/s for 60 s", requests: 3000, intake: "8.8 ms", p50: "20.8 s", p95: "40.7 s", done: "102.9 s", hubspot: 489, peak: 57 },
  { run: "Throughput, 4 workers", load: "50/s for 60 s", requests: 3000, intake: "7.5 ms", p50: "0.64 s", p95: "0.86 s", done: "60.7 s", hubspot: 543, peak: 91 },
  { run: "Burst, 4 workers", load: "1,000 in 10 s", requests: 1000, intake: "23.3 ms", p50: "2.97 s", p95: "5.04 s", done: "15.2 s", hubspot: 138, peak: 91 },
  { run: "Burst, one worker killed at 5 s", load: "1,000 in 10 s", requests: 1000, intake: "25.6 ms", p50: "3.96 s", p95: "7.94 s", done: "26.3 s", hubspot: 138, peak: 81 },
] as const;

export const HUBSPOT_LIMIT = 100; // per rolling 10 s, enforced by the mock with 429s
export const HUBSPOT_BUDGET = 90; // what the workers allow themselves, shared in Redis

/** A burst: 1,000 requests = 850 people + 75 of them again on a second channel + 75 exact re-sends. */
export const BURST = { requests: 1000, resends: 75, secondChannel: 75, messages: 925, contacts: 850 } as const;

/** The worker kill (load/results.md, "The worker kill"). */
export const KILL = { killAtS: 5, inFlight: 10, lockS: 15, doneS: 26.3, baselineDoneS: 15.2 } as const;

/** The race: one new person on WhatsApp and the form at the same moment, 10 trials per edition. */
export const RACE = { trials: 10, n8nDoubled: 10, prodOne: 10 } as const;

/** AI tokens per lead read: the average over the demo's recorded sample reads, as the provider reported them. */
const t = recordings.tokens;
const recordedOn = Object.values(recordings.entries as Record<string, { recordedAt: string }>).map((e) => e.recordedAt).sort().at(-1)!;
export const TOKENS = {
  input: t.avgInput, output: t.avgOutput, total: t.avgInput + t.avgOutput, reads: t.counted,
  model: t.models.map((m) => m.split(":")[1]).join(", "),
  on: new Date(recordedOn).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }),
};

const tps = (run: (typeof RUNS)[number]) => Math.round(run.requests / parseFloat(run.done));
const fmt = (n: number) => n.toLocaleString("en-US");
const roundTo = (n: number, step: number) => Math.round(n / step) * step;

/** The proof strip: each number links to where it was measured. */
export const PROOF = [
  { big: `${fmt(BURST.requests)} leads in 10 s`, small: "0 lost, 0 doubled", href: "/scale#results" },
  { big: `${tps(RUNS[0])} leads/s`, small: "per worker; 4 workers keep pace with 50/s", href: "/scale#results" },
  { big: "Under 26 ms", small: "to accept an inquiry (p95, every run)", href: "/scale#results" },
  { big: `${RUNS[2].peak} of ${HUBSPOT_LIMIT}`, small: "HubSpot's limit per 10 s, never crossed", href: "/scale#hubspot" },
  { big: `≈${fmt(roundTo(TOKENS.total, 100))} tokens`, small: `of AI per lead (${fmt(TOKENS.input)} in, ${TOKENS.output} out)`, href: "#faq-cost" },
] as const;
