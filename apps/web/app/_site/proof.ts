// The measured facts the site leads with, in one place so the home page and /scale can't disagree.
// Sources: load/results.md (one `pnpm load:all` run, 2026-12-20; the worker-kill run repeated after a fix the same day)
// and n8n/WHEN-TO-MOVE-OFF-N8N.md (race).
// RUNS, BURST and KILL were measured locally with the model and HubSpot mocked; REAL used the real services.
// The live site runs in record mode on QStash.
// Token use comes from the live model itself: `pnpm record:ai` stores what the provider reported for each sample read.
import recordings from "../../../../fixtures/recordings/extract.json" with { type: "json" };
import timings from "../../../../fixtures/recordings/live-timings.json" with { type: "json" };

export const MEASURED_ON = "20 Dec 2026";
export const RACE_ON = "20 Dec 2026";

/** The real run: `pnpm load:real --yes-real`, run rmy4htsh3 (load/results.md). Seconds count from the first message stored. */
export const REAL = {
  on: "26 Dec 2026", requests: 1000, sentWithinS: 10, workers: 4, atOnce: 100, messages: 939, resends: 61, secondChannel: 92, people: 847,
  contacts: 822, calledSpam: 25, hot: 434, intakeP50: "3.6 ms", intakeP95: "18.4 ms", aiP50: "2.7 s", aiP95: "10.2 s", leadP50: "17.4 s", leadP95: "36.1 s",
  aiDoneS: 45.1, sheetDoneS: 45.7, hubspotDoneS: 47.9, slackDoneS: 509.2, aiRetries: 363, aiCost: "$1.04",
  hubspotRequests: 78, hubspotPeak: 30,
} as const;

export const RUNS = [
  { run: "Throughput, 1 worker", load: "50/s for 60 s", requests: 3000, intake: "10.5 ms", p50: "65.2 s", p95: "123.8 s", done: "190.3 s", hubspot: 540, peak: 30 },
  { run: "Throughput, 2 workers", load: "50/s for 60 s", requests: 3000, intake: "10.1 ms", p50: "22.8 s", p95: "43.2 s", done: "105.3 s", hubspot: 531, peak: 57 },
  { run: "Throughput, 4 workers", load: "50/s for 60 s", requests: 3000, intake: "8.0 ms", p50: "0.64 s", p95: "0.86 s", done: "60.6 s", hubspot: 540, peak: 91 },
  { run: "Burst, 4 workers", load: "1,000 in 10 s", requests: 1000, intake: "27.4 ms", p50: "4.44 s", p95: "6.59 s", done: "16.7 s", hubspot: 150, peak: 91 },
  { run: "Burst, one worker stopped at 5 s (crash test)", load: "1,000 in 10 s", requests: 1000, intake: "22.9 ms", p50: "4.18 s", p95: "8.39 s", done: "29.0 s", hubspot: 159, peak: 90 },
] as const;

export const HUBSPOT_LIMIT = 100; // per rolling 10 s, enforced by the mock with 429s
/** `pnpm real:check` against a real free HubSpot account, Slack channel and Google Sheet: 5 fake messages, read back, 18 checks. */
export const HUBSPOT_CHECK = { on: "22 Dec 2026", messages: 5, checks: 18, medianMs: (timings as { hubspot: { medianMs: number } }).hubspot.medianMs } as const;
export const HUBSPOT_BUDGET = 90; // what the workers allow themselves, shared in Redis

/** A burst: 1,000 requests = 847 people + 92 of them again on a second channel + 61 exact re-sends. */
export const BURST = { requests: 1000, resends: 61, secondChannel: 92, messages: 939, contacts: 847 } as const;

/** The worker kill (load/results.md, "The worker kill"). */
export const KILL = { killAtS: 5, inFlight: 10 /* jobs a worker holds at once (WORKER_CONCURRENCY) */, lockS: 15, doneS: 29.0, baselineDoneS: 16.7 } as const;

/** The race: one new person on WhatsApp and the form at the same moment, 10 trials per edition. */
export const RACE = { trials: 10, n8nDoubled: 10, prodOne: 10 } as const;

/** AI tokens per lead, both calls together: the average over the demo's recorded sample leads, as the provider reported them. */
const t = recordings.tokens;
const recordedOn = Object.values({ ...recordings.entries, ...recordings.drafts } as Record<string, { recordedAt: string }>).map((e) => e.recordedAt).sort().at(-1)!;
export const TOKENS = {
  input: t.avgInput, output: t.avgOutput, total: t.avgInput + t.avgOutput, reads: t.counted,
  model: t.models.map((m) => m.split(":")[1]).join(", "),
  on: new Date(recordedOn).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }),
};

const fmt = (n: number) => n.toLocaleString("en-US");
const roundTo = (n: number, step: number) => Math.round(n / step) * step;

/** Paid Gemini 3.5 Flash-Lite rates per million tokens (Google's pricing page, checked 2026-11-28), for the cost line. */
export const PRICE = { input: 0.3, output: 2.5 } as const;
/** Dollars per 100 leads at those rates, from the recorded token average. */
export const PER_100 = (100 * (TOKENS.input * PRICE.input + TOKENS.output * PRICE.output)) / 1e6;

/** The strip under the heading: what it does for you, each linked to the place that shows it. */
export const PROOF = [
  { big: "You approve every follow-up", small: "the AI drafts day 0, 2 and 5; on Require approval nothing goes out until you say so", href: "#demo" },
  { big: "Your rules, your scores", small: "edit the list the AI scores leads by, in plain words", href: "#demo" },
  { big: "No lead lost in a rush", small: `${fmt(REAL.requests)} inquiries in ${REAL.sentWithinS} s through the real Gemini, HubSpot, Slack and Google Sheets: every one read and logged, nothing sent twice`, href: "/scale" },
  { big: "Same person, one contact", small: "WhatsApp, form and email matched by phone, email or name", href: "#faq-twice" },
  { big: `≈${(roundTo(TOKENS.total, 100) / 1000).toFixed(1)}K tokens a lead`, small: `about $${PER_100.toFixed(2)} per 100 leads at paid rates`, href: "#faq-cost" },
] as const;
