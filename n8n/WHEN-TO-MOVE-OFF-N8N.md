# When to move off the n8n edition

The n8n edition does the whole job, and it passes the same 20-lead suite as the production edition. For a business
taking a few dozen inquiries a day, it is the right choice: cheaper to run, and anyone comfortable in n8n can change it.
This note covers where it stops being enough, starting with one case that was measured.

## The measured case: one person, two channels, the same moment

**The test** ([suite/race.ts](../suite/race.ts), `pnpm race --target n8n|prod`). A new person sends a WhatsApp
message and submits the web form with the same phone number, at the same moment. That happens when someone fills
in the form and then messages "just sent you a form" right away, or when an ad points to both. Each trial uses a
new person, and the script counts that phone number's HubSpot contacts once both messages are processed.

**Result, 20 December 2026 (same as on 11 December), n8n 2.16.1, 10 trials each, against the mock HubSpot:**

| Edition | One contact | Two contacts |
|---|---|---|
| n8n | 0 of 10 | **10 of 10** |
| Production | **10 of 10** | 0 of 10 |

**Why n8n doubles it.** Each message starts its own execution. Both search HubSpot for the phone number before
either has created the contact, so both find nothing and both create one. Sent a few seconds apart, the n8n
edition does merge them (fixture F03 in the suite). Only simultaneous messages slip through.

**Why production doesn't.** Matching runs against Postgres under a short lock on the person's email and phone, and
unique indexes on both reject a second contact even if the lock were lost. The second message waits a moment, finds
the first contact and merges into it.

**What it costs the business.** Two HubSpot contacts and two deals for one person, two day-0 follow-ups, and two Slack
alerts if the lead is hot. Someone has to notice and merge them by hand.

## Other limits, from how n8n runs

These follow from the design. Unlike the race, they were not measured as failures:

- **HubSpot's rate limit (100 requests per 10 s) is not shared.** Each execution calls HubSpot on its own, with
  nothing counting requests across executions. A burst of a few hundred inquiries can draw 429s, and those runs fail
  and land in the error workflow. The production edition shares one budget in Redis across every worker and
  batches the writes: 1,000 inquiries in 10 s on the real HubSpot peaked at 30 of 100, none refused
  ([load/results.md](../load/results.md)).
- **A failed run stops where it failed.** The error workflow posts to Slack and someone decides what to re-run. The
  production edition retries on its own, skips the steps already done, and sends every side effect through an outbox,
  so a retry never sends a second alert or follow-up.
- **Visibility is the execution log.** There are no traces across steps, no queue-depth or lead-time metrics, and
  no dashboard.

## Signs it's time to move

- Inquiries arrive in bursts: campaigns, ads, a mention in the news.
- The same people write on more than one channel, and duplicate contacts start showing up in HubSpot.
- The error workflow reports HubSpot 429s.
- Someone needs to answer "what happened to this lead, and how long did it take?" without opening executions one
  by one.

## If you stay on n8n for now

Two mitigations, **neither tested here**:

- **Make the phone property unique in HubSpot** (the workflow writes `lr_phone_e164`). Then the second create fails
  instead of making a duplicate. That run fails, the error workflow posts to Slack, and someone re-runs it once the
  first contact exists.
- **Run executions one at a time.** n8n can cap how many production executions run at once
  (`N8N_CONCURRENCY_PRODUCTION_LIMIT`; check the n8n docs for your version). A cap of 1 removes the race, but bursts
  then queue up behind each other.
