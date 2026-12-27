// The FAQ ("Common questions" in the docs): the worries a business has before trusting automation with its leads, each answered with what
// the system does and one measured number, linked to where it was measured. Nothing here is a claim we didn't test.
// Each question is a <details> dropdown, closed until clicked; a link to one (the proof strip's #faq-cost) opens it.
import { ChevronDown } from "lucide-react";
import { OpenFromLink } from "./OpenFromLink";
import { BURST, HUBSPOT_CHECK, HUBSPOT_LIMIT, KILL, MEASURED_ON, REAL, RACE, RUNS, TOKENS } from "./proof";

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
    proof: `On the real HubSpot, ${REAL.requests.toLocaleString("en-US")} inquiries in ${REAL.sentWithinS} s peaked at ${REAL.hubspotPeak} of ${HUBSPOT_LIMIT}. In the heaviest test, against a stand-in, the peak was ${RUNS[2].peak}. No rate-limit error in either.`, href: "/scale#hubspot",
  },
  {
    id: "faq-slack", q: "Will Slack ping me twice for one lead?",
    a: "Each alert is keyed by the lead's id, so a retry finds the alert already sent and skips it. Only hot leads alert, plus any lead a person should check.",
    proof: `In the ${REAL.requests.toLocaleString("en-US")}-inquiry test on the real Slack, ${REAL.hot} hot leads got ${REAL.hot} alerts, none twice, even though some calls to Slack got no answer.`, href: "/scale#real",
  },
  {
    id: "faq-chase", q: "Will it keep chasing a lead who already replied?",
    a: "The AI drafts three follow-ups for day 0, 2 and 5, by your writing rules. On Require approval each asks you on its day to approve, edit or reject it; on Auto-send it goes out on its day. When the lead writes back, on any channel, the ones not sent yet are stopped, approved or not.",
    proof: "Try it above: skip ahead, then reply as the lead.", href: "#demo",
  },
  {
    id: "faq-wrong", q: "What if the AI gets one wrong?",
    a: "Its answer is checked against the message before anything happens. A person is only filtered as spam if the message itself also reads like a sales pitch or a scam; otherwise they stay a lead, you get an alert to check them, and nothing is sent until you approve it. An email, phone number, name or company the AI made up isn't used, and a budget that isn't in the message is pointed out. If the AI never answers, the lead still arrives, marked unread. It can still misjudge a score, but no one is dropped on its word alone, and filtered messages stay listed with a Not spam button.",
    proof: `In the ${REAL.requests.toLocaleString("en-US")}-inquiry test, before this check existed, the AI called ${REAL.calledSpam} real customers spam. Run over those saved answers, the check keeps all ${REAL.calledSpam}.`, href: "/scale#real",
  },
  {
    id: "faq-cost", q: "What does the AI cost per lead?",
    a: `One model call reads each inquiry, and a second one writes the three follow-ups for a new lead: together about ${TOKENS.input.toLocaleString("en-US")} tokens in (the instructions, the message and the facts) and ${TOKENS.output} out. Every score comes with the model's reason, and spam still gets a sheet row, so you can check what it decided.`,
    proof: `Average of ${TOKENS.reads} sample leads by ${TOKENS.model}, recorded ${TOKENS.on}.`,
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
        The {REAL.requests.toLocaleString("en-US")}-inquiry test used the real services on {REAL.on}; the crash and scaling tests used stand-ins on {MEASURED_ON}. Details are on <a href="/scale" className="underline">Load tests</a>.
      </p>
    </section>
  );
}
