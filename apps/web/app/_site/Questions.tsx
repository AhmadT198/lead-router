// The FAQ ("Common questions" in the docs): the worries a business has before trusting automation with its leads, each answered with what
// the system does and one measured number, linked to where it was measured. Nothing here is a claim we didn't test.
// Each question is a <details> dropdown, closed until clicked; a link to one (the proof strip's #faq-cost) opens it.
import { ChevronDown } from "lucide-react";
import { OpenFromLink } from "./OpenFromLink";
import { BURST, HUBSPOT_CHECK, HUBSPOT_LIMIT, KILL, MEASURED_ON, RACE, RUNS, TOKENS } from "./proof";

const QUESTIONS: { id: string; q: string; a: React.ReactNode; proof: string; href?: string }[] = [
  {
    id: "faq-crash", q: "What if the server crashes halfway?",
    a: "Every inquiry is stored before anything else happens, and each step is recorded when it finishes. A job that dies is picked up again and carries on from its last finished step.",
    proof: `In a planned crash test, one worker was stopped ${KILL.killAtS} s into a burst of ${BURST.requests.toLocaleString("en-US")}: same counts at the end, nothing lost, nothing sent twice.`, href: "/scale#kill",
  },
  {
    id: "faq-twice", q: "What if the same person writes twice?",
    a: "Messages are matched to people by email, by phone in any format, or by a close name at the same company. A second message joins the first contact instead of making a new one.",
    proof: `Same person on WhatsApp and the form at the same moment: 1 contact in ${RACE.trials} of ${RACE.trials} trials (the n8n version made 2).`, href: "/n8n#differ",
  },
  {
    id: "faq-hubspot", q: "What ends up in HubSpot?",
    a: "Each person becomes one Contact, however many times and on whichever channels they write. Each request becomes a Deal linked to that Contact: its name and description say what they asked for, and Lead Router fields hold the tier (hot, warm, cold) and the AI's score. A new Deal starts in your pipeline's first stage, so it shows on your Deals board straight away. Replies within 14 days update the same Deal; a new request after 14 quiet days opens a second one. A budget in a currency your account doesn't use goes in the description, not the Amount. The demo on this page keeps these records on its own board instead of sending them, so visitors never write into a real account.",
    proof: `Run end to end against a real HubSpot account, Slack channel and Google Sheet on ${HUBSPOT_CHECK.on}: ${HUBSPOT_CHECK.messages} test messages, all ${HUBSPOT_CHECK.checks} checks passed, about ${(HUBSPOT_CHECK.medianMs / 1000).toFixed(1)} s per HubSpot sync. See the screenshots.`, href: "/scale#crm",
  },
  {
    id: "faq-limit", q: "What if a busy hour hits HubSpot's rate limit?",
    a: `All workers share one budget of 90 requests per 10 seconds, under HubSpot's ${HUBSPOT_LIMIT}. Past that, contacts wait in a queue and go out in bigger batches.`,
    proof: `Peak at 50 leads a second: ${RUNS[2].peak} of ${HUBSPOT_LIMIT}, and not one rate-limit error.`, href: "/scale#hubspot",
  },
  {
    id: "faq-slack", q: "Will Slack ping me twice for one lead?",
    a: "Each alert is keyed by the lead's id, so a retry finds the alert already sent and skips it. Only hot leads alert at all.",
    proof: "One alert for every hot lead, and never two, checked on every load-test run. On the real Slack, a retry after a recreated crash found its alert and didn't post again.", href: "/scale#crm",
  },
  {
    id: "faq-chase", q: "Will it keep chasing a lead who already replied?",
    a: "The AI drafts three follow-ups for day 0, 2 and 5, by your writing rules. On Require approval each waits for you to approve, edit or reject it; on Auto-send it goes out on its day. When the lead writes back, on any channel, the ones not sent yet are stopped, approved or not.",
    proof: "Try it above: skip ahead, then reply as the lead.", href: "#demo",
  },
  {
    id: "faq-cost", q: "What does the AI cost per lead?",
    a: `One model call reads each inquiry: about ${TOKENS.input.toLocaleString("en-US")} tokens in (the instructions and the message) and ${TOKENS.output} out (the lead record and the three follow-up drafts). Every score comes with the model's reason, and spam still gets a sheet row, so you can check what it decided.`,
    proof: `Average of ${TOKENS.reads} sample reads by ${TOKENS.model}, recorded ${TOKENS.on}.`,
  },
];

export function Questions() {
  return (
    <section aria-labelledby="faq-h" className="wrap pb-16">
      <h2 id="faq-h" className="display text-[1.75rem]">FAQ</h2>
      <p className="mt-1 max-w-[64ch] text-muted">The usual worries before handing your leads to automation, and what happened when we tested each one. Click a question to see the answer.</p>
      <div className="mt-6 border-b border-line">
        {QUESTIONS.map((x) => (
          <details key={x.id} id={x.id} className="faq group scroll-mt-6 border-t border-line">
            <summary className="flex min-h-[44px] cursor-pointer list-none items-center justify-between gap-4 py-3.5 text-[1.0625rem] font-semibold [&::-webkit-details-marker]:hidden">
              {x.q}
              <ChevronDown aria-hidden size={20} className="shrink-0 text-muted transition-transform duration-200 group-open:rotate-180" />
            </summary>
            <div className="max-w-[72ch] pb-4 pr-9">
              <p className="text-muted">{x.a}</p>
              <p className="mt-2 text-sm font-semibold text-accent-text">
                {x.href ? <a href={x.href} className="underline decoration-1 underline-offset-2">{x.proof}</a> : x.proof}
              </p>
            </div>
          </details>
        ))}
      </div>
      <OpenFromLink ids={QUESTIONS.map((x) => x.id)} />
      <p className="mt-6 text-xs text-muted">
        Load tests ran on one machine on {MEASURED_ON}, with HubSpot and the AI model mocked; the details are on <a href="/scale" className="underline">Load tests</a>.
      </p>
    </section>
  );
}
