# Load test results

Two sets: one run on the **real** services (26 Dec 2026), and five runs on stand-ins (20 Dec 2026).

## The real run, 2026-12-26

`pnpm load:real --yes-real` ([real.ts](real.ts)), run `rmy4htsh3`, 14:07 to 14:15 UTC. 1,000 requests in 10 s through the real
intake, queue and 4 workers (25 leads at a time each) into Gemini 3.5 Flash-Lite on Google Cloud, a free HubSpot account, a
Slack channel and a new Google Sheet. Everything was then read back from the services.

**Still made up:** the people and their messages. WhatsApp messages were signed and posted to our own intake, not sent through
WhatsApp. Follow-ups were written by the AI and held, never sent.

| Check | Result |
|---|---|
| Requests answered 200 | 1,000 of 1,000 |
| Messages stored (61 exact re-sends dropped) | 939 of 939 |
| Leads finished, none failed | 939 |
| People who are a contact, or were called spam | 822 + 25 = 847 of 847 |
| **Real requests the AI called spam** | **25: this check failed** (below) |
| HubSpot: contacts, deals, deals linked to their contact | 822, 822, 822 |
| HubSpot requests, peak in 10 s, refused | 78, 30 of 100, 0 |
| Slack alerts for hot leads | 434 for 434, none twice |
| Sheet rows | 939 for 939, none twice |
| Dead letters, failed sends | 0, 0 |

| Time | Half within | 95% within | All done (from the first message stored) |
|---|---|---|---|
| Accepting a message | 3.6 ms | 18.4 ms | |
| AI reading one message (the successful try) | 2.7 s | 10.2 s | 45.1 s |
| One lead, stored to finished | 17.4 s | 36.1 s | |
| Google Sheet | | | 45.7 s |
| HubSpot | | | 47.9 s |
| Slack (about one post a second per channel) | | | 509.2 s |

**AI cost:** about $1.04, from 1,099,728 input and 284,132 output tokens at $0.30 / $2.50 per million. Google's bill was not
yet available to compare.

**Changed since:** this run read each message and wrote its replies in one AI call. Since 27 Dec the replies are a second, separate
call for each new lead, so these times and costs describe the earlier version. The 1,000 requests haven't been repeated.

### What went wrong

- **25 real requests were called spam.** All asked for a logo and brand kit, which the demo agency doesn't offer, and the
  prompt counted "anything that is not an inquiry about the business's services" as spam. Spam gets no contact. The prompt
  (`extract-v4`) now says a request the business doesn't serve is a poor fit, not spam. The same 25 messages, read again on
  Gemini's free tier, all came out cold or warm, and two real spam messages were still caught. The 1,000 were not run again.
  Since then the AI's "spam" also needs signs of a pitch or a scam in the message itself (`packages/core/src/safety.ts`).
  Run over this run's 939 saved answers (`pnpm check:replay rmy4htsh3`), that check keeps all 25 and marks 1 other lead.
- **363 AI calls were refused and retried.** Google Cloud's own graph shows 429s, its rate limit. 302 leads needed a second or
  third try, and they finished last. All 939 were read.
- **A few sends got no answer:** 10 Slack posts and one 363-row sheet append. Those can't be blindly retried, so the
  app looks in the channel or the sheet first. The read-back found nothing missing and nothing twice.
- **The script's own read-back crashed** on a dropped connection to Slack after everything was sent. It now retries, and
  `--verify <run>` reads a finished run back without sending anything. The results above come from that.

A 20-request trial the same day passed every check.

## The runs on stand-ins, 2026-12-20

Measured on 2026-12-20 with one `pnpm load:all` run ([all.sh](all.sh)) on one development machine (Linux, Docker),
14:02–14:11 UTC, on the version where the model also drafts the follow-ups and each lead reads its board's rules. The
worker-kill run failed in that set and was repeated after a fix, at about 14:25 UTC (see "A bug these tests found").
Each run writes its numbers to `load/out/<run>/result.json`.

### Setup

- **Intake:** the Next.js app, a production build, one process on the host. Traffic comes from k6 (`grafana/k6:1.5.0`), which replays pre-generated requests at a constant rate ([k6/replay.js](k6/replay.js)).
- **Workers:** containers built from [deploy/docker/worker.Dockerfile](../deploy/docker/worker.Dockerfile), scaled with Compose. Each runs 10 jobs at once.
- **Database and queue:** Postgres 17 and Redis 7 in Docker on the same machine.
- **Mocked, not real:** the model and HubSpot are the mock server. The mock model answers after **300–800 ms**, about what a hosted model takes, so the workers are doing real waiting. The mock HubSpot enforces the real limit: **100 requests per rolling 10 s**, with 429 above it. Slack, Sheets and follow-up sends are mocks too.
- **Follow-ups were part of the load.** Every new contact's follow-up #1 is due at once, so it was sent during the run, competing with lead jobs for the workers. The day-2 and day-5 follow-ups were stopped when each run was verified, and their delayed jobs removed.
- **Our side of the HubSpot limit:** every worker shares one rolling window in Redis, with a budget of **90 per 10 s**.
- **The data:** generated by [gen.ts](gen.ts). Every person is distinct, fake, and has their own email domain.
  - **Bursts:** 1,000 requests. That is 847 people, plus 92 of them writing again on another channel (WhatsApp, then the form with the same phone), plus 61 exact re-sends of earlier requests. The run must end with 939 messages and 847 contacts. (Until 2026-12-20 the mix was 850 / 75 / 75; it was changed so the two planted counts don't look alike.)
- **Pass means** every check in [verify.ts](verify.ts) holds:
  - messages stored = unique messages sent
  - every message became exactly one finished lead
  - contacts = distinct people
  - HubSpot created no contact or deal twice
  - HubSpot never received more than 100 requests in 10 s
  - one Slack alert for every hot lead, and never two
  - one sheet row per lead
  - no dead letters
  - one follow-up #1 per contact, and nobody gets it twice

## Results

| Run | Requests | Result | Intake p95 | Lead time p50 / p95 | All done after | HubSpot requests (peak / 10 s) |
|---|---|---|---|---|---|---|
| Throughput, 1 worker, 50/s for 60 s | 3,000 | **pass** | 10.5 ms | 65.2 s / 123.8 s | 190.3 s | 540 (30) |
| Throughput, 2 workers, 50/s for 60 s | 3,000 | **pass** | 10.1 ms | 22.8 s / 43.2 s | 105.3 s | 531 (57) |
| Throughput, 4 workers, 50/s for 60 s | 3,000 | **pass** | 8.0 ms | 0.64 s / 0.86 s | 60.6 s | 540 (91) |
| Burst, 4 workers, 1,000 in 10 s | 1,000 | **pass** | 27.4 ms | 4.44 s / 6.59 s | 16.7 s | 150 (91) |
| **Burst, 4 workers, one killed at 5 s** | 1,000 | **pass** (after the fix) | 22.9 ms | 4.18 s / 8.39 s | 29.0 s | 159 (90) |

The two burst rows are from about 16:40 UTC, with the new mix (below). The first burst on a freshly started web server
answered with an intake p95 of 509 ms (the server was cold; in `load:all` the throughput runs warm it up first), so it
was run again on the warm server: that is the row above. Both passed every check. Before the mix changed, the kill run
also passed three times in a row after the fix (25.7 s to 29.7 s to finish).

![Grafana during the 2026-12-10 load:all run](../docs/img/grafana-load.png)

The dashboard during the earlier 2026-12-10 run (local time, UTC+2; metrics were off for the 2026-12-20 run). Its stat
panels are Prometheus estimates; the table's counts come from the database.

Every run: 0 lost, 0 duplicated, 0 HubSpot 429s, 0 dead letters, and one follow-up #1 per contact (3,000 or 847), never two.

- **Lead time** runs from the message being stored to the pipeline finishing.
- **"All done after"** runs from the first message stored to the last lead finished.

### What the numbers say

- **Workers scale linearly until they catch up with traffic.**
  - One worker finishes about **16 leads/s** (3,000 in 190 s). That's 10 jobs at a time, each waiting about 0.55 s on the model.
  - Two finish about **28/s**.
  - Four keep up with 50/s: lead time stays under a second, and everything is done 0.6 s after the last request.
- **Intake stays fast whatever the workers do.** The webhook only stores the message and queues a job, so its p95 stays at 8–27 ms even while a backlog of thousands builds up behind it.
- **HubSpot is the next ceiling.**
  - At 50 leads/s with 4 workers, HubSpot traffic reached our 90-per-10-s budget.
  - Past that, leads still finish at the workers' speed, but their CRM sync waits in the outbox. The batcher then sends bigger batches (up to 100 contacts in 3 requests), so the sync catches up without crossing the limit.
  - The mock never saw more than 91 in 10 s, against HubSpot's 100. The one above our 90 is the gap between taking a slot in Redis and the request reaching HubSpot.

## The worker kill

Five seconds into the burst, [run.ts](run.ts) runs `docker kill` on one of the four worker containers, by container id. That is SIGKILL: no shutdown and no chance to finish anything (the container exits 137).

- **What it hit:** the jobs that worker had in hand, up to 10 at a time, at whatever step each was on.
- **How they recovered:** their jobs' locks expired after 15 s. BullMQ's stall check gave them to the other workers, and the pipeline skipped any step that had already finished.
- **Result:** the run ended exactly like the one without a kill (939 messages, 847 contacts, nothing created twice). It just took longer: 29 s instead of 17 s. That's the 15 s lock expiry, up to 10 s until the next stall check, and any claim the dead worker held being waited out (below).

## Bugs these tests found

### 2026-12-20: a dead worker's claim sent a lead to the dead letters

In the 2026-12-20 set, the worker-kill run failed: 1 of 925 leads ended in the dead-letter table, its sheet row missing.

- **What went wrong:** the killed worker held the claim on that lead's sheet row ("being sent"). Such a claim only
  counts as stale after 30 s, but the job's retries come 2 s and 4 s apart, so all three saw "being sent by another
  worker" and the job gave up.
- **The fix:** a retry that finds a claim held now waits until it would be stale, then looks again: by then a live
  sender has finished, or the dead one's claim is checked before anything is re-sent
  ([outbox.ts](../packages/service/src/outbox.ts), `sendOnce`).
- **The tests:** one for a claim held by a dead worker (waited out, checked, sent once), one for a live sender that
  finishes meanwhile (nothing sent twice).
- **After the fix:** the worker-kill run passed three times in a row. A kill lands at a random step, so those runs
  don't prove the claim case came up; the tests do.

### 2026-12-10: the contact lookup missed a same-phone match

An earlier burst run, before the measured set above, failed: 2 of 925 leads ended in the dead-letter table.

- **What went wrong:** the contact lookup took any 50 candidates with a similar name, in no order. With 850 generated names, the contact with the *same phone number* was sometimes left out. Creating a "new" contact then hit the unique phone index on every retry.
- **The fix:** the lookup now puts exact email and phone matches first, then the closest names ([pipeline.ts](../packages/service/src/pipeline.ts), `candidates`).
- **The test:** a regression test creates 60 look-alike names and fails without the fix.
- **The two stuck leads:** they were replayed with `pnpm replay --all` and finished. That run's other numbers also came out right: 925 messages, 850 contacts, nothing created twice in HubSpot.

## Not covered here

- **A worker crash on the real services.** The kill was only tested on the mocks.
- **Bigger setups.** No runs with more than 4 workers or above 100 requests/s.
- **More than one web process,** or the QStash backend under load.
- **Tracing under load:** it was off during these runs.
- **Kill timing:** only one worker was killed, at one moment per run. A worker dying right after HubSpot answered a batch is covered by a test instead (the row stuck in `sending` is sent again under the same keys and HubSpot creates nothing twice), not by this run.
- **Later follow-ups.** Day 2 and day 5 were not sent (the follow-up unit was one real day). The reply-stops-follow-ups rule is covered by tests and the 20-lead suite instead.
