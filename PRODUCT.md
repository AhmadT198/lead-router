# Lead Router: product notes

**What it is.** AI lead intake for a small service business. Inquiries arrive by WhatsApp, a website form and email.
Each one is read by a model, scored, matched to the person if they wrote before, synced to HubSpot, sent to Slack
when it's hot, written to a Google Sheet, and followed up on day 0, 2 and 5 until the lead replies.

**The sample business.** Pixel & Pine Studio, a made-up web studio. Every lead on the site is fake
(`.example` domains, `+1 555 01xx` numbers).

**Who the site is for.** Owners of small agencies and clinics, and the people who would hire someone to build this.
They should leave believing two things: no inquiry gets lost or doubled, and the follow-ups stop by themselves.

**The primary job on `/`.** Send an inquiry as a lead and watch it go through the pipeline.

**The proof the site shows (all real, all measured):**
- The pipeline rail shows each step's real time from the database.
- "Deliver it again" re-sends the same message id and shows it being ignored.
- A second message from the same person lands on the same card as "Merged, not duplicated".
- "Skip ahead 2 days" and "Reply as …" show follow-ups being sent, then stopped.
- `/scale` shows the load test numbers from `load/results.md`.

**Constraints:**
- Nothing invented: no testimonials, customer logos or statistics beyond the measured runs.
- Say what is mocked. Locally the model, HubSpot, Slack, Sheets and follow-up sends are the mock server.
- Each visitor gets their own sandbox (an httpOnly cookie), so nobody sees anyone else's leads.
- The demo API refuses to run on a public deploy until Turnstile, per-network limits and an LLM budget exist.
