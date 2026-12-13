import type { Metadata } from "next";
import { Download } from "lucide-react";
import workflow from "../../../../n8n/lead-router.workflow.json" with { type: "json" };
import recording from "../../../../n8n/run-recording.json" with { type: "json" };

export const metadata: Metadata = { title: "n8n edition" };

const KIND: Record<string, string> = {
  webhook: "Webhook", code: "Code", respondToWebhook: "Respond", removeDuplicates: "Remove duplicates", chainLlm: "LLM chain",
  lmChatOpenAi: "Chat model", outputParserStructured: "Output parser", if: "If", httpRequest: "HTTP request", wait: "Wait",
};
const GROUPS: { title: string; from: string; to: string }[] = [
  { title: "Intake", from: "Form webhook", to: "Drop repeats" },
  { title: "Read and score", from: "Read the lead (LLM)", to: "Spam?" },
  { title: "HubSpot", from: "Find candidates in HubSpot", to: "Link deal to contact" },
  { title: "Slack and the sheet", from: "Hot?", to: "Append to sheet" },
  { title: "Follow-ups on day 0, 2 and 5", from: "New contact?", to: "Send follow-up 3" },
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
    <div className="max-w-[1000px]">
      <h1 className="text-[1.875rem] font-semibold leading-tight tracking-[-0.02em]">The same lead intake, built in n8n</h1>
      <p className="mt-3 text-base leading-relaxed text-muted">
        One n8n workflow of {nodes.length} nodes does the job of the production edition: three webhooks, the same prompt and schema, the same
        scoring rules, HubSpot, Slack, a Google Sheet and the day 0, 2 and 5 follow-ups. The same 20-lead test suite runs against both
        editions on every push, and both must give the same fields, tiers and contacts.
      </p>
      <div className="mt-5 flex flex-wrap gap-3">
        <a className="btn btn-primary" href="/api/n8n/workflow" download>
          <Download size={16} aria-hidden /> Download the workflow JSON
        </a>
        <a className="btn btn-secondary" href="https://github.com/AhmadT198/lead-router/blob/main/n8n/SETUP.md">Read the setup guide</a>
      </div>

      <h2 className="mt-10 text-xl font-semibold">The workflow in n8n</h2>
      <div className="mt-3 overflow-x-auto rounded-panel border border-line bg-surface" tabIndex={0} role="region" aria-label="Workflow canvas, scrolls sideways">
        <picture>
          <source srcSet="/img/n8n-canvas-dark.png" media="(prefers-color-scheme: dark)" />
          <img
            src="/img/n8n-canvas-light.png" width={5028} height={540} className="h-[270px] w-auto max-w-none"
            alt="The n8n canvas: three webhooks (form, WhatsApp, email) join into one line of nodes: normalize, answer the webhook, drop repeats, read the lead with the model, tier, spam check, HubSpot search and upserts, Slack alert for hot leads, sheet row, then three follow-ups with waits for day 2 and day 5 and a reply check before each."
          />
        </picture>
      </div>
      <p className="mt-2 text-sm text-muted">Scroll sideways to follow it from the webhooks to the third follow-up. n8n {(recording as { n8nVersion: string }).n8nVersion}.</p>

      <h2 className="mt-10 text-xl font-semibold">One recorded run</h2>
      <p className="mt-3 text-base leading-relaxed text-muted">
        A hot WhatsApp lead (&ldquo;{(recording as { message: string }).message}&rdquo;) through the workflow above, against the mock services, with a
        day shortened to {unit} s. The webhook was answered after {secs(at("Answer the webhook")!.startMs)}, the HubSpot contact and deal and the
        Slack alert were done by {secs(at("Slack alert")!.startMs + at("Slack alert")!.tookMs)}, and the day-0 follow-up went out at{" "}
        {secs(at("Send follow-up 1")!.startMs)}. The day-2 and day-5 follow-ups followed at {secs(at("Send follow-up 2")!.startMs)} and{" "}
        {secs(at("Send follow-up 3")!.startMs)}, each after checking HubSpot that the lead hadn&apos;t replied.
      </p>
      <details className="mt-3">
        <summary className="cursor-pointer text-sm font-medium text-accent-text">Every node in the run ({runs.length})</summary>
        <div className="mt-2 overflow-x-auto rounded-panel border border-line" tabIndex={0} role="region" aria-label="Node runs, scrolls sideways on small screens">
          <table className="tabular w-full min-w-[480px] border-collapse bg-surface text-sm">
            <caption className="sr-only">Each node of the recorded run, when it started and how long it took</caption>
            <thead className="bg-surface-2 text-left text-xs text-muted">
              <tr>
                <th scope="col" className="px-3 py-2 font-medium">Node</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">Started after</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">Took</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">Items out</th>
              </tr>
            </thead>
            <tbody>
              {runs.map((r) => (
                <tr key={`${r.node}-${r.startMs}`} className="border-t border-line">
                  <th scope="row" className="px-3 py-1.5 text-left font-normal">{r.node}</th>
                  <td className="px-3 py-1.5 text-right">{secs(r.startMs)}</td>
                  <td className="px-3 py-1.5 text-right">{r.tookMs} ms</td>
                  <td className="px-3 py-1.5 text-right">{r.items}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>

      <h2 className="mt-10 text-xl font-semibold">What the workflow does</h2>
      <ol className="mt-4 grid gap-4 md:grid-cols-2">
        {GROUPS.map((g) => (
          <li key={g.title} className="card p-4">
            <h3 className="font-semibold">{g.title}</h3>
            <ul className="mt-2 space-y-1 text-sm">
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

      <h2 className="mt-10 text-xl font-semibold">Where the two editions differ</h2>
      <div className="mt-3 overflow-x-auto rounded-panel border border-line" tabIndex={0} role="region" aria-label="Comparison table, scrolls sideways on small screens">
        <table className="w-full min-w-[680px] border-collapse bg-surface text-sm">
          <caption className="sr-only">How each edition handles the hard cases</caption>
          <thead className="bg-surface-2 text-left text-xs text-muted">
            <tr>
              <th scope="col" className="px-3 py-2 font-medium">Case</th>
              <th scope="col" className="px-3 py-2 font-medium">n8n edition</th>
              <th scope="col" className="px-3 py-2 font-medium">Production edition</th>
            </tr>
          </thead>
          <tbody>
            {COMPARE.map(([k, a, b]) => (
              <tr key={k} className="border-t border-line align-top">
                <th scope="row" className="px-3 py-2 text-left font-medium">{k}</th>
                <td className="px-3 py-2 text-muted">{a}</td>
                <td className="px-3 py-2">{b}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-4 text-base leading-relaxed text-muted">
        For a studio taking a few dozen inquiries a day, the n8n edition is enough and easier to change. The production edition is for
        when bursts, a shared HubSpot limit or several workers make a lost or doubled lead expensive. The load tests behind that are
        on the <a className="text-accent-text underline" href="/scale">load tests page</a>.
      </p>
    </div>
  );
}
