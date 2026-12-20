import type { Metadata } from "next";
import { Download } from "lucide-react";
import { PageHead, SectionHead } from "../_site/PageHead";
import { RACE } from "../_site/proof";
import workflow from "../../../../n8n/lead-router.workflow.json" with { type: "json" };
import recording from "../../../../n8n/run-recording.json" with { type: "json" };

export const metadata: Metadata = { title: "n8n edition" };

const KIND: Record<string, string> = {
  webhook: "Webhook", code: "Code", respondToWebhook: "Respond", removeDuplicates: "Remove duplicates", chainLlm: "LLM chain",
  lmChatOpenAi: "Chat model", outputParserStructured: "Output parser", if: "If", httpRequest: "HTTP request", wait: "Wait",
};
// Grouped under the production edition's station names, so the two editions map one to one. (n8n writes the sheet
// row before scheduling follow-ups; production does it last. The work is the same.)
const GROUPS: { title: string; prod: string; from: string; to: string }[] = [
  { title: "Inlets", prod: "Intake: three webhooks, repeats dropped", from: "Form webhook", to: "Drop repeats" },
  { title: "Read", prod: "Read", from: "Read the lead (LLM)", to: "Spam?" },
  { title: "Match and HubSpot", prod: "Match, HubSpot", from: "Find candidates in HubSpot", to: "Link deal to contact" },
  { title: "Slack and Sheet", prod: "Slack, Sheet", from: "Hot?", to: "Append to sheet" },
  { title: "Follow-ups", prod: "Follow-ups: day 0, 2 and 5", from: "New contact?", to: "Send follow-up 3" },
];
const nodes = (workflow as { nodes: { name: string; type: string }[] }).nodes;
const group = (g: (typeof GROUPS)[number]) => {
  const a = nodes.findIndex((n) => n.name === g.from);
  const b = nodes.findIndex((n) => n.name === g.to);
  return a < 0 || b < 0 ? [] : nodes.slice(a, b + 1);
};

type NodeRun = { node: string; startMs: number; tookMs: number; items: number };
const runs = (recording as { nodes: NodeRun[] }).nodes;
const at = (name: string) => runs.find((r) => r.node === name);
const secs = (ms: number) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);
const unit = Number(/was (\d+) s/.exec((recording as { about: string }).about)?.[1] ?? 30);

const COMPARE: [string, string, string][] = [
  ["The same message twice", "Remove Duplicates node, keyed on channel and message id", "Unique key in Postgres on channel and message id"],
  ["The same person again", "Searches HubSpot for likely matches, applies the same matching rules, then creates or updates", "Matches in Postgres by email, phone or a close name at the same company, under a lock"],
  ["One new person on two channels at the same moment", "Two HubSpot contacts in 10 of 10 trials: both runs search before either creates", "One contact in 10 of 10 trials"],
  ["HubSpot's 100 requests per 10 s", "Each run calls HubSpot on its own; nothing counts across runs", "One budget of 90 per 10 s in Redis, shared by every worker, and batched writes"],
  ["A crash halfway", "The run fails; the error workflow posts to Slack", "Finished steps are skipped on retry, and every write goes through an outbox, so nothing is sent twice"],
  ["Seeing what happened", "n8n's execution log", "Traces from webhook to HubSpot, Prometheus metrics and a Grafana dashboard"],
];

export default function N8n() {
  return (
    <>
      <PageHead title="The same lead intake, built in n8n">
        <p>
          One n8n workflow of {nodes.length} nodes does the job of the production edition: three webhooks, the same prompt and schema, the
          same scoring rules, HubSpot, Slack, a Google Sheet and the day 0, 2 and 5 follow-ups. The same 20-lead test suite runs against
          both editions on every push, and both must give the same fields, tiers and contacts.
        </p>
        <div className="mt-6 flex flex-wrap gap-3">
          <a className="btn btn-primary" href="/api/n8n/workflow" download>
            <Download size={16} aria-hidden /> Download the workflow JSON
          </a>
          <a className="btn btn-secondary" href="https://github.com/AhmadT198/lead-router/blob/main/n8n/SETUP.md">Read the setup guide</a>
        </div>
      </PageHead>

      <div className="wrap pb-16 pt-12">
        <SectionHead id="race">Where they part: one person, two channels, the same moment</SectionHead>
        <p className="mt-3 max-w-[68ch] text-muted">
          A new person sends a WhatsApp message and fills in the web form with the same phone number at the same moment. Each edition
          ran it {RACE.trials} times against the mock HubSpot.
        </p>
        <div className="mt-6 grid gap-4 md:grid-cols-2">
          <div className="card p-5">
            <p className="text-sm font-semibold text-muted">n8n edition</p>
            <p className="display mt-2 text-[2.25rem] leading-none text-hot">2 contacts</p>
            <p className="mt-2 text-sm">in <span className="num">{RACE.n8nDoubled}</span> of <span className="num">{RACE.trials}</span> trials. Both executions search HubSpot before either has created the contact, so both create one.</p>
          </div>
          <div className="card p-5">
            <p className="text-sm font-semibold text-muted">Production edition</p>
            <p className="display mt-2 text-[2.25rem] leading-none text-good">1 contact</p>
            <p className="mt-2 text-sm">in <span className="num">{RACE.prodOne}</span> of <span className="num">{RACE.trials}</span> trials. A lock on the phone and email, and unique keys in Postgres, let only one of them create it.</p>
          </div>
        </div>
        <p className="mt-3 text-sm text-muted">
          Sent a few seconds apart, n8n merges them correctly. The full write-up is in{" "}
          <a className="text-accent-text underline" href="https://github.com/AhmadT198/lead-router/blob/main/n8n/WHEN-TO-MOVE-OFF-N8N.md">WHEN-TO-MOVE-OFF-N8N.md</a>.
        </p>

        <SectionHead>The workflow in n8n</SectionHead>
        <div className="mt-4 overflow-x-auto rounded-panel border border-line bg-surface" tabIndex={0} role="region" aria-label="Workflow canvas, scrolls sideways">
          <picture>
            <source srcSet="/img/n8n-canvas-dark.png" media="(prefers-color-scheme: dark)" />
            <img
              src="/img/n8n-canvas-light.png" width={5028} height={540} loading="lazy" className="h-[270px] w-auto max-w-none"
              alt="The n8n canvas: three webhooks (form, WhatsApp, email) join into one line of nodes: normalize, answer the webhook, drop repeats, read the lead with the model, tier, spam check, HubSpot search and upserts, Slack alert for hot leads, sheet row, then three follow-ups with waits for day 2 and day 5 and a reply check before each."
            />
          </picture>
        </div>
        <p className="mt-2 text-sm text-muted">Scroll sideways to follow it from the webhooks to the third follow-up. n8n {(recording as { n8nVersion: string }).n8nVersion}.</p>

        <SectionHead>The same stations, node by node</SectionHead>
        <ol className="mt-6 grid gap-x-8 gap-y-8 md:grid-cols-2 lg:grid-cols-3">
          {GROUPS.map((g) => (
            <li key={g.title}>
              <div className="flex items-center gap-2">
                <span aria-hidden className="block size-3 rounded-full bg-chart" />
                <h3 className="display text-lg">{g.title}</h3>
              </div>
              <p className="mt-1 pl-5 text-xs text-muted">Production: {g.prod}</p>
              <ul className="ml-[5px] mt-3 space-y-1.5 border-l-2 border-line pl-4 text-sm">
                {group(g).map((n) => {
                  const kind = n.type.split(".").pop() ?? n.type;
                  return (
                    <li key={n.name} className="flex justify-between gap-3">
                      <span className="min-w-0 break-words">{n.name}</span>
                      <span className="shrink-0 text-xs text-faint">{KIND[kind] ?? kind}</span>
                    </li>
                  );
                })}
              </ul>
            </li>
          ))}
        </ol>

        <SectionHead>One recorded run</SectionHead>
        <p className="mt-4 max-w-[72ch] leading-relaxed text-muted">
          A hot WhatsApp lead (&ldquo;{(recording as { message: string }).message}&rdquo;) through the workflow above, against the mock services, with a
          day shortened to {unit} s. The webhook was answered after {secs(at("Answer the webhook")!.startMs)}, the HubSpot contact and deal and the
          Slack alert were done by {secs(at("Slack alert")!.startMs + at("Slack alert")!.tookMs)}, and the day-0 follow-up went out at{" "}
          {secs(at("Send follow-up 1")!.startMs)}. The day-2 and day-5 follow-ups followed at {secs(at("Send follow-up 2")!.startMs)} and{" "}
          {secs(at("Send follow-up 3")!.startMs)}, each after checking HubSpot that the lead hadn&apos;t replied.
        </p>
        <details className="mt-3">
          <summary className="cursor-pointer text-sm font-semibold text-accent-text">Every node in the run ({runs.length})</summary>
          <div className="mt-2 overflow-x-auto rounded-panel border border-line" tabIndex={0} role="region" aria-label="Node runs, scrolls sideways on small screens">
            <table className="tabular w-full min-w-[480px] border-collapse bg-surface text-sm">
              <caption className="sr-only">Each node of the recorded run, when it started and how long it took</caption>
              <thead className="bg-surface-2 text-left text-xs text-muted">
                <tr>
                  <th scope="col" className="px-3 py-2 font-semibold">Node</th>
                  <th scope="col" className="px-3 py-2 text-right font-semibold">Started after</th>
                  <th scope="col" className="px-3 py-2 text-right font-semibold">Took</th>
                  <th scope="col" className="px-3 py-2 text-right font-semibold">Items out</th>
                </tr>
              </thead>
              <tbody>
                {runs.map((r) => (
                  <tr key={`${r.node}-${r.startMs}`} className="border-t border-line">
                    <th scope="row" className="px-3 py-1.5 text-left font-normal">{r.node}</th>
                    <td className="num px-3 py-1.5 text-right">{secs(r.startMs)}</td>
                    <td className="num px-3 py-1.5 text-right">{r.tookMs} ms</td>
                    <td className="num px-3 py-1.5 text-right">{r.items}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>

        <SectionHead>Where the two editions differ</SectionHead>
        <div className="mt-4 overflow-x-auto rounded-panel border border-line" tabIndex={0} role="region" aria-label="Comparison table, scrolls sideways on small screens">
          <table className="w-full min-w-[680px] border-collapse bg-surface text-sm">
            <caption className="sr-only">How each edition handles the hard cases</caption>
            <thead className="bg-surface-2 text-left text-xs text-muted">
              <tr>
                <th scope="col" className="px-3 py-2 font-semibold">Case</th>
                <th scope="col" className="px-3 py-2 font-semibold">n8n edition</th>
                <th scope="col" className="px-3 py-2 font-semibold">Production edition</th>
              </tr>
            </thead>
            <tbody>
              {COMPARE.map(([k, a, b]) => (
                <tr key={k} className="border-t border-line align-top">
                  <th scope="row" className="px-3 py-2 text-left font-semibold">{k}</th>
                  <td className="px-3 py-2 text-muted">{a}</td>
                  <td className="px-3 py-2">{b}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-4 max-w-[72ch] leading-relaxed text-muted">
          For a studio taking a few dozen inquiries a day, the n8n edition is enough and easier to change. The production edition is for
          when bursts, a shared HubSpot limit or several workers make a lost or doubled lead expensive. The load tests behind that are
          on the <a className="text-accent-text underline" href="/scale">load tests page</a>.
        </p>
      </div>
    </>
  );
}
