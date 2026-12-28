# Lead Router: product notes

**What it is.** AI lead intake for a small service business. Inquiries arrive by WhatsApp, a website form and email.
Each one is read by a model, scored, matched to the person if they wrote before, synced to HubSpot, sent to Slack
when it's hot, written to a Google Sheet, and followed up on day 0, 2 and 5 until the lead replies.

**The sample business.** Demo Studio, a made-up web studio. Every lead on the site is fake, and reads as fake: the demo's
samples (`fixtures/demo-samples.json`) are "Demo user 1" … "Demo user 5" at "Demo Dental Clinic", "Demo Law Firm" and so on,
with `.example` domains and `+1 555 01xx` numbers. The test fixtures (`fixtures/leads.json`) keep realistic fake names.

**Who the site is for.** Owners of small agencies and clinics, and the people who would hire someone to build this.
They should leave believing it is reliable: no inquiry gets lost or doubled, and the follow-ups stop by themselves.

**The primary job on `/`.** Try the demo: send a sample lead, skip ahead two days, reply as the lead. The section is
labelled as a demo ("Try the demo", a "Demo data" badge). A four-step tracker shows the progress, and the next button sits on
the lead's card, beside the thing it changes.

**The proof the site shows (all real, all measured):**
- The first screen: "Your leads, all in one place", then five short facts (`apps/web/app/_site/proof.ts`), each
  linked to its evidence, with a line saying the 1,000-inquiry test used the real services and made-up leads. The token
  number is the live model's own count, stored by `pnpm record:ai` in `fixtures/recordings/extract.json`.
- The route follows the visitor's inquiry: an isometric node graph (`apps/web/app/_demo/NodeRoute.tsx`) whose
  ball hops to the station reached, beside the six stations as text with their real times from the database.
- The FAQ answers the usual worries (a crash, the same person twice, HubSpot's limit, double Slack alerts,
  chasing a lead who replied, AI cost), each with one measured number and a link to where it was measured.
- "Deliver it again" re-sends the same message id and shows it being ignored.
- A second message from the same person lands on the same card, which says so ("Their web form message joined this card").
- "Skip ahead 2 days" and "Reply as …" show follow-ups being sent, then stopped.
- The Rules tab shows the AI's scoring rules and follow-up writing rules as lists the visitor can edit, plus the
  sending switch: Auto-send, or Require approval (the default), where each AI-drafted follow-up asks on its card, on its
  own day, for Approve, Edit or Reject.
- "Write your own" always goes to the live AI model and needs a passed Cloudflare bot check. When it can't run (the
  local stand-in, no model key, today's budget used up, or the check not passed yet) it is greyed out and says why;
  the samples still work.
- `/scale` shows the load test numbers from `load/results.md`.

**Constraints:**
- Nothing invented: no testimonials, customer logos or statistics beyond the measured runs.
- Say what is mocked. Locally the model, HubSpot, Slack, Sheets and follow-up sends are the mock server.
- Each visitor gets their own sandbox (an httpOnly cookie), so nobody sees anyone else's leads.
- The demo API refuses to run on a public deploy until Turnstile, per-network limits and an LLM budget exist.
