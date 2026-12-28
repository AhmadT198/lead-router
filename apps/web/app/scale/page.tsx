import type { Metadata } from "next";
import { BURST, HUBSPOT_BUDGET, HUBSPOT_CHECK, HUBSPOT_LIMIT, KILL, MEASURED_ON, REAL, RUNS } from "../_site/proof";
import { PageHead, SectionHead } from "../_site/PageHead";

export const metadata: Metadata = {
  title: "Load tests",
  description: "1,000 made-up inquiries in 10 seconds through the real Gemini, HubSpot, Slack and Google Sheets: what arrived, how long it took and what went wrong. Plus crash and scaling tests on stand-ins.",
};

const fmt = (n: number) => n.toLocaleString("en-US");

export default function Scale() {
  return (
    <>
      <PageHead title="1,000 inquiries in 10 seconds, through the real Gemini, HubSpot, Slack and Google Sheets">
        <p>
          Run on {REAL.on}, then read back from each service. Every message was read by the AI and logged, and nothing was
          sent twice. The AI also made a mistake: it called {REAL.calledSpam} real requests spam. The crash and scaling tests
          further down used stand-ins.
        </p>
      </PageHead>

      <div className="wrap pb-16 pt-12">
        <SectionHead id="real">Where the 1,000 went</SectionHead>
        <Ledger />

        <SectionHead id="times">How long each part took</SectionHead>
        <p className="mt-3 max-w-[68ch] text-muted">
          Everything except Slack was done within {Math.ceil(REAL.hubspotDoneS)} seconds of the first message. Slack takes about one message a second
          per channel, so {REAL.hot} alerts took eight and a half minutes.
        </p>
        <DoneChart />
        <dl className="mt-8 grid max-w-[880px] gap-x-10 sm:grid-cols-2">
          {REAL_ROWS.map(([k, v]) => (
            <div key={k} className="flex items-baseline justify-between gap-4 border-t border-line py-2.5 text-sm">
              <dt className="text-muted">{k}</dt>
              <dd className="num text-right font-semibold">{v}</dd>
            </div>
          ))}
        </dl>

        <SectionHead id="wrong">What went wrong</SectionHead>
        <ul className="mt-4 max-w-[72ch] list-disc space-y-3 pl-5 leading-relaxed">
          <li><strong className="font-semibold">The AI called {REAL.calledSpam} real requests spam.</strong> They asked for a logo, which the demo agency doesn&apos;t offer, and the instructions let that count as spam. Spam gets a sheet row but no HubSpot contact, so {REAL.people} people became {REAL.contacts} contacts. The instructions are fixed: the same {REAL.calledSpam} messages, read again, all came out as poor-fit leads. A check was added too: the AI alone can no longer drop anyone. Run over this test&apos;s saved answers, it keeps all {REAL.calledSpam}. The 1,000 were not run again.</li>
          <li><strong className="font-semibold">Gemini refused {REAL.aiRetries} calls for coming too fast.</strong> Each went back in the queue and was tried again until it was read. About a third of the leads needed more than one try, and they finished last.</li>
          <li><strong className="font-semibold">A few calls to Slack and Google Sheets got no answer.</strong> A blind retry could post twice, so the app looks in the channel or the sheet first. The read-back found one alert per hot lead and one row per message.</li>
        </ul>

        <SectionHead id="crm">What lands in HubSpot, Slack and the Sheet</SectionHead>
        <p className="mt-3 max-w-[68ch] text-muted">
          A smaller, slower check, with pictures. It ran through the whole pipeline against a real free HubSpot account, a real Slack
          channel and a real Google Sheet on {HUBSPOT_CHECK.on}: {HUBSPOT_CHECK.messages} fake messages from two made-up people,
          each result read back from the service. All {HUBSPOT_CHECK.checks} checks passed. One recreates a crash right after a
          Slack alert was posted, then retries the lead: the retry found the alert in the channel and didn&apos;t post a second
          one. A HubSpot sync (contact, deal, link)
          took about {(HUBSPOT_CHECK.medianMs / 1000).toFixed(1)} s.
        </p>
        <figure className="mt-6">
          <img src="/img/hubspot-contact-two-deals.png" width={1560} height={603} loading="lazy" alt="HubSpot contact record for Demo user 1, with a fake example.com email and phone number, and two linked deals in the right column, both in the Appointment Scheduled stage." className="h-auto w-full rounded-panel border border-line" />
          <figcaption className="mt-2 max-w-[68ch] text-sm text-muted">One person, two requests. Demo user 1 emailed about a website, replied two days later (same Deal), then asked for an online shop 16 days after that (a second Deal). A WhatsApp message from their phone joined the same Contact.</figcaption>
        </figure>
        <figure className="mt-8">
          <img src="/img/hubspot-deal-fields.png" width={1568} height={513} loading="lazy" alt="The second deal in HubSpot: Sales Pipeline, stage Appointment Scheduled, and the Lead Router fields: deal key ending in :2, score 76, tier Hot." className="h-auto w-full rounded-panel border border-line" />
          <figcaption className="mt-2 max-w-[68ch] text-sm text-muted">The Lead Router fields on that second Deal: the AI's score (76) and the tier it gives (Hot). <code>pnpm hubspot:setup</code> creates these fields in your account.</figcaption>
        </figure>
        <figure className="mt-8">
          <img src="/img/hubspot-deals-board.png" width={1568} height={716} loading="lazy" alt="HubSpot Deals board: three deals in the Appointment Scheduled column, including Demo Dental, a booking chatbot for the clinic, with an amount of $1,200." className="h-auto w-full rounded-panel border border-line" />
          <figcaption className="mt-2 max-w-[68ch] text-sm text-muted">New Deals start in the pipeline&apos;s first stage, so they show on the board. The $1,200 budget was quoted in dollars and fills the Amount; the euro budgets went into the descriptions, because this account doesn&apos;t take euros.</figcaption>
        </figure>
        <figure className="mt-8">
          <img src="/img/slack-alert.png" width={1094} height={140} loading="lazy" alt="Three Slack messages from the Lead Router bot: Hot lead 82 and Hot lead 85 for Demo user 1 of Demo Bike Shop, a new website, budget 4000 EUR, and Hot lead 76 for an online shop for spare parts, budget 6500 EUR." className="h-auto w-full rounded-panel border border-line" />
          <figcaption className="mt-2 max-w-[68ch] text-sm text-muted">The Slack alerts. Only hot leads (a score of 75 or more) post one, so the message scored 74 and Demo user 2&apos;s request (35) stayed quiet.</figcaption>
        </figure>
        <figure className="mt-8">
          <img src="/img/sheets-rows.png" width={1568} height={152} loading="lazy" alt="Five rows in the Google Sheet: channel, contact key, merged and merged by, name, company, need, budget, urgency, language, score and tier for each of the five test messages." className="h-auto w-full rounded-panel border border-line" />
          <figcaption className="mt-2 max-w-[68ch] text-sm text-muted">The Google Sheet gets a row for every message, hot or not. The merged column shows the reply and the WhatsApp message joining Demo user 1, the second by phone.</figcaption>
        </figure>

        <SectionHead id="stand-ins">Crash and scaling tests, on stand-ins</SectionHead>
        <p className="mt-3 max-w-[68ch] text-muted">
          These five runs on {MEASURED_ON} used a mock AI model and a mock HubSpot that enforces the real limit, so they show how
          the queue and workers behave, not how fast the real services are. Every run passed every check: nothing lost or
          duplicated, and one day-0 follow-up per contact.
        </p>

        <SectionHead id="hubspot">HubSpot never went over its limit</SectionHead>
        <p className="mt-3 max-w-[68ch] text-muted">
          HubSpot allows {HUBSPOT_LIMIT} requests in any 10 seconds. The workers share one budget of {HUBSPOT_BUDGET} in Redis, so the
          busiest 10 seconds of each run stayed under the limit, and the stand-in never had to refuse a request. The run on the
          real HubSpot peaked at {REAL.hubspotPeak}.
        </p>
        <HubspotChart />

        <SectionHead id="kill">Crash test: stopping a worker mid-burst changed nothing but the time</SectionHead>
        <p className="mt-3 max-w-[68ch] text-muted">
          A planned test: {KILL.killAtS} seconds into a burst, one of the four workers got SIGKILL with up to {KILL.inFlight} jobs in hand. Their job
          locks expired after {KILL.lockS} s, the other workers took them over and skipped any step already finished; a send the dead
          worker had claimed was waited out and checked, never sent twice. The run ended with the same {fmt(BURST.messages)} messages
          and {fmt(BURST.contacts)} contacts as the run without a kill.
        </p>
        <KillTimeline />

        <SectionHead id="results">Every run on stand-ins</SectionHead>
        <div className="mt-4 overflow-x-auto rounded-panel border border-line" tabIndex={0} role="region" aria-label="Results table, scrolls sideways on small screens">
          <table className="tabular w-full min-w-[760px] border-collapse bg-surface text-sm">
            <caption className="sr-only">Load test results on stand-ins, by run</caption>
            <thead className="bg-surface-2 text-left text-xs text-muted">
              <tr>
                <th scope="col" className="px-3 py-2 font-semibold">Run</th>
                <th scope="col" className="px-3 py-2 font-semibold">Traffic</th>
                <th scope="col" className="px-3 py-2 text-right font-semibold">Intake p95</th>
                <th scope="col" className="px-3 py-2 text-right font-semibold">Lead time p50 / p95</th>
                <th scope="col" className="px-3 py-2 text-right font-semibold">All done after</th>
                <th scope="col" className="px-3 py-2 text-right font-semibold">HubSpot requests (peak per 10 s)</th>
              </tr>
            </thead>
            <tbody>
              {RUNS.map((r) => (
                <tr key={r.run} className="border-t border-line">
                  <th scope="row" className="px-3 py-2 text-left font-semibold">{r.run}</th>
                  <td className="px-3 py-2 text-muted">{r.load}</td>
                  <td className="num px-3 py-2 text-right">{r.intake}</td>
                  <td className="num px-3 py-2 text-right">{r.p50} / {r.p95}</td>
                  <td className="num px-3 py-2 text-right">{r.done}</td>
                  <td className="num px-3 py-2 text-right">{r.hubspot} ({r.peak})</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-muted">
          <li><strong className="font-semibold text-text">Lead time</strong> runs from the message being stored to the pipeline finishing.</li>
          <li>Each burst is {fmt(BURST.contacts)} people, {BURST.secondChannel} of them writing again on a second channel, plus {BURST.resends} exact re-sends.</li>
        </ul>

        <SectionHead>What the stand-in runs say</SectionHead>
        <ul className="mt-4 max-w-[72ch] list-disc space-y-3 pl-5 leading-relaxed">
          <li>Workers scale until they keep up with traffic. One finishes about 16 leads a second, two about 28, and four keep pace with 50 a second with lead times under one second.</li>
          <li>Intake stays fast whatever the workers do. The webhook only stores the message and queues a job, so its p95 stayed between 8 and 27 ms while thousands of jobs waited.</li>
          <li>HubSpot is the next limit. At 50 leads a second the sync reached its budget; leads kept finishing, and the CRM batches grew (up to 100 contacts in 3 requests) instead of crossing the limit.</li>
        </ul>

        <SectionHead>The dashboard during an earlier run</SectionHead>
        <figure className="mt-4">
          <img src="/img/grafana-load.png" width={1719} height={738} loading="lazy" alt="Grafana dashboard during the load tests: 11 thousand leads processed, 304 duplicates caught, HubSpot peak 90 per 10 seconds, 0 HubSpot 429s, 0 dead letters, 4 peak workers, and charts of leads per second by tier and messages received per second." className="h-auto w-full rounded-panel border border-line" />
          <figcaption className="mt-2 text-sm text-muted">Grafana during the same five runs on 10 Dec 2026 (metrics were off for the latest set), local time (UTC+2). Its stat panels are Prometheus estimates; the counts above come from the database.</figcaption>
        </figure>

        <SectionHead>How it was run</SectionHead>
        <p className="mt-4 max-w-[72ch] leading-relaxed text-muted">
          <strong className="font-semibold text-text">The real run:</strong> made-up leads, sent with k6 to a production build on one development
          machine with {REAL.workers} workers reading {REAL.atOnce} leads at a time between them. Gemini 3.5 Flash-Lite ran on Google Cloud, with a free
          HubSpot account, a Slack channel and a new Google Sheet. WhatsApp messages were signed and posted to our own intake, not
          sent through WhatsApp, and follow-ups were drafted but not sent. The AI read each message and drafted its follow-ups in one
          call then; the drafts are a second call now, which adds to the AI time and hasn&apos;t been load-tested.
        </p>
        <p className="mt-4 max-w-[72ch] leading-relaxed text-muted">
          <strong className="font-semibold text-text">The stand-in runs:</strong> the model and HubSpot were a mock server. The mock model answers after 300 to 800 ms, about what a hosted model takes, and the
          mock HubSpot enforces the real limit with 429s above it. Postgres 17, Redis 7 and the workers ran in Docker on the same machine.
          Not covered: a worker crash during a real-services run, real WhatsApp, more than 4 workers, more than one web process, and the QStash backend under load.
          Scripts and the full write-up are in <a className="text-accent-text underline" href="https://github.com/AhmadT198/lead-router/tree/main/load">load/</a> on GitHub.
        </p>
      </div>
    </>
  );
}

/** The real run as a route: requests in, messages read, contacts made, nothing sent twice. */
function Ledger() {
  const stations = [
    { n: fmt(REAL.requests), label: "inquiries came in", note: "all within 10 seconds, as WhatsApp, form and email messages" },
    { n: fmt(REAL.messages), label: "read by the AI", note: `the test re-sent ${REAL.resends} messages on purpose; each repeat was dropped` },
    { n: fmt(REAL.contacts), label: "HubSpot contacts", note: `from ${REAL.people} people: ${REAL.secondChannel} wrote on two channels and were merged, and ${REAL.calledSpam} were wrongly called spam` },
    { n: "0", label: "sent twice", note: `${REAL.hot} Slack alerts for ${REAL.hot} hot leads, and ${REAL.messages} sheet rows for ${REAL.messages} messages` },
  ];
  return (
    <ol className="mt-6 grid gap-y-6 sm:grid-cols-2 lg:grid-cols-4" aria-label="A burst, step by step">
      {stations.map((s, i) => (
        <li key={s.label} className="relative pr-6">
          <div className="flex items-center" aria-hidden>
            <span className={`block size-3 rounded-full ${i === stations.length - 1 ? "bg-good" : "bg-chart"}`} />
            {i < stations.length - 1 && <span className="ml-1 hidden h-[2px] flex-1 bg-chart lg:block" />}
          </div>
          <p className="display mt-3 text-[2.5rem] leading-none">{s.n}</p>
          <p className="mt-1 font-semibold">{s.label}</p>
          <p className="text-sm text-muted">{s.note}</p>
        </li>
      ))}
    </ol>
  );
}

const REAL_ROWS: [string, string][] = [
  ["Accepting a message (half / 95% within)", `${REAL.intakeP50} / ${REAL.intakeP95}`],
  ["AI reading one message (half / 95% within)", `${REAL.aiP50} / ${REAL.aiP95}`],
  ["One lead, start to finish (half / 95% within)", `${REAL.leadP50} / ${REAL.leadP95}`],
  ["AI cost, from the tokens used", REAL.aiCost],
  ["HubSpot requests in total", String(REAL.hubspotRequests)],
  ["HubSpot, busiest 10 seconds", `${REAL.hubspotPeak} of ${HUBSPOT_LIMIT} allowed`],
];

/** When each service had everything, on one time axis. One series, so no legend. */
function DoneChart() {
  const span = 700; // room after the Slack bar for its label on a 320 px screen
  const rows = [
    { label: "AI had read every message", s: REAL.aiDoneS },
    { label: "Google Sheet had every row", s: REAL.sheetDoneS },
    { label: "HubSpot had every contact", s: REAL.hubspotDoneS },
    { label: "Slack had every alert", s: REAL.slackDoneS },
  ];
  const say = (s: number) => (s < 60 ? `${s.toFixed(1)} s` : `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`);
  return (
    <figure className="mt-6 max-w-[880px]">
      <div className="grid grid-cols-[minmax(0,14rem)_minmax(0,1fr)] items-center gap-x-4 gap-y-2 max-sm:grid-cols-1 max-sm:gap-y-1">
        {rows.map((r) => (
          <div key={r.label} className="contents">
            <p className="text-sm font-semibold max-sm:mt-3">{r.label}</p>
            <div className="flex h-7 items-center gap-2">
              <span className="block h-3.5 rounded-r-[4px] bg-chart" style={{ width: `${(r.s / span) * 100}%` }} title={`${r.label}: ${say(r.s)}`} />
              <span className="num whitespace-nowrap text-sm font-semibold">{say(r.s)}</span>
            </div>
          </div>
        ))}
      </div>
      <figcaption className="mt-3 text-sm text-muted">Time from the first message stored to the last one done.</figcaption>
    </figure>
  );
}

/** Peak HubSpot requests in any 10 s, per run, against the budget (90) and the limit (100). One series, so no legend. */
function HubspotChart() {
  const max = 110;
  const pct = (v: number) => `${(v / max) * 100}%`;
  return (
    <figure className="mt-6 max-w-[880px]">
      <div className="grid grid-cols-[minmax(0,13rem)_minmax(0,1fr)] gap-x-4 max-sm:grid-cols-1">
        <div className="max-sm:hidden" />
        <div className="relative h-11 text-xs text-muted sm:h-6" aria-hidden>
          <span className="absolute -translate-x-full whitespace-nowrap pr-1.5 font-semibold" style={{ left: pct(HUBSPOT_BUDGET) }}>Budget {HUBSPOT_BUDGET}</span>
          <span className="absolute -translate-x-full whitespace-nowrap pr-1.5 font-semibold text-danger max-sm:top-5 sm:translate-x-0 sm:pl-1.5 sm:pr-0" style={{ left: pct(HUBSPOT_LIMIT) }}>Limit {HUBSPOT_LIMIT}</span>
        </div>
        {RUNS.map((r) => (
          <div key={r.run} className="contents">
            <p className="py-2 text-sm leading-5 max-sm:pb-0">{r.run}</p>
            <div className="relative py-2">
              <span aria-hidden className="absolute inset-y-0 border-l border-dashed border-line-strong" style={{ left: pct(HUBSPOT_BUDGET) }} />
              <span aria-hidden className="absolute inset-y-0 border-l-2 border-danger" style={{ left: pct(HUBSPOT_LIMIT) }} />
              <div className="flex h-5 items-center gap-2">
                <span className="block h-3.5 rounded-r-[4px] bg-chart" style={{ width: pct(r.peak) }} title={`${r.run}: peak ${r.peak} requests in 10 s`} />
                <span className="num text-sm font-semibold">{r.peak}</span>
              </div>
            </div>
          </div>
        ))}
      </div>
      <figcaption className="mt-3 text-sm text-muted">
        Busiest 10 seconds of HubSpot traffic per run, as counted by the stand-in. The one request above our budget of {HUBSPOT_BUDGET} is the gap
        between taking a slot in Redis and the request reaching HubSpot.
      </figcaption>
    </figure>
  );
}

/** Two bursts on one time axis: without a kill, and with a worker killed at 5 s. */
function KillTimeline() {
  // Room after the longest bar for its "29.7 s" label, even on a 320 px screen (a fixed 34 overflowed once it grew).
  const span = Math.ceil(Math.max(KILL.doneS, KILL.baselineDoneS)) + 8;
  const pct = (s: number) => `${(s / span) * 100}%`;
  const rows = [
    { label: "No kill", done: KILL.baselineDoneS, kill: false },
    { label: "One worker stopped on purpose", done: KILL.doneS, kill: true },
  ];
  return (
    <figure className="mt-6 max-w-[880px]">
      <div className="grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)] items-center gap-x-4 gap-y-4 max-sm:grid-cols-1 max-sm:gap-y-1">
        {rows.map((r) => (
          <div key={r.label} className="contents">
            <p className="text-sm font-semibold max-sm:mt-3">{r.label}</p>
            <div className="relative h-10">
              <span className="absolute left-0 top-3 block h-3.5 rounded-r-[4px] bg-chart" style={{ width: pct(r.done) }} title={`${r.label}: all done after ${r.done} s`} />
              {r.kill && (
                <>
                  <span aria-hidden className="absolute top-1 block h-8 border-l-2 border-amber" style={{ left: pct(KILL.killAtS) }} />
                  <span aria-hidden className="absolute top-[2.125rem] block h-[2px] bg-amber" style={{ left: pct(KILL.killAtS), width: pct(KILL.lockS) }} />
                </>
              )}
              <span className="num absolute top-2.5 whitespace-nowrap pl-2 text-sm font-semibold" style={{ left: pct(r.done) }}>{r.done} s</span>
            </div>
          </div>
        ))}
        <div className="max-sm:hidden" />
        <div className="relative h-5 text-xs text-muted" aria-hidden>
          {[0, 10, 20, 30].map((t) => <span key={t} className="num absolute -translate-x-1/2 whitespace-nowrap first:translate-x-0" style={{ left: pct(t) }}>{t} s</span>)}
        </div>
      </div>
      <figcaption className="mt-3 text-sm text-muted">
        All leads done after {KILL.baselineDoneS} s without a kill and {KILL.doneS} s with one. The amber mark is the kill at {KILL.killAtS} s; the
        line after it is the {KILL.lockS} s lock expiry, plus up to 10 s until the next stall check.
      </figcaption>
    </figure>
  );
}
