# Lead Router

AI lead intake for small service businesses. Inquiries from WhatsApp, a website form and email are read by a
model, scored, matched to the person if they wrote before, synced to HubSpot, sent to Slack when hot, written to a
Google Sheet, and followed up on day 0, 2 and 5 until the lead replies.

It is built twice: once as an **n8n workflow** and once as a **production TypeScript service** that scales out.
Both pass the same 20-lead test suite.

The sample business is Demo Studio, a made-up web studio. Every lead in this repo is fake; the demo's samples are named "Demo user 1" and so on.

**Live demo:** https://lead-router-lilac.vercel.app (Vercel, QStash, Supabase; nothing you send there leaves the app).
**Video (under 3 min, with chapters):** https://lead-router-lilac.vercel.app/video, made with [video/](video/) (a Playwright take of
the real app, an AI narration voice, ffmpeg).

## The business case

A small studio gets inquiries in three places. Replies are slow when someone has to notice the message first. The
same person writing twice becomes two CRM records. Follow-ups depend on someone remembering them, and they
sometimes go out after the lead has already answered.

Lead Router does that work as each message arrives:

- **Every inquiry is read and scored the moment it arrives**, on any channel. The model pulls out what the lead
  needs, their budget, their timeline and their language. A message in Arabic or Spanish is summarised in English
  for the team, and the suggested first reply is in the lead's own language.
  Code, not the model, sets the tier: hot at 75 and up, warm 40–74, cold below 40, plus spam.
- **Hot leads reach Slack at once,** with the name, company, score, what they need and their budget.
- **One person is one contact.** A second message by email, phone, or a close name at the same company is merged
  into the same HubSpot contact instead of creating a duplicate.
- **Follow-ups go out on day 0, 2 and 5, and stop by themselves** when the lead writes back. The AI writes each one
  by the business's writing rules. With **Require approval** (the demo's default) each waits for a person to approve,
  edit or reject it. With **Auto-send** it goes out on its day.
- **The scoring rules and the writing rules are lists anyone can edit:** on the demo's Rules tab, per visitor.
  [Every path through the demo](docs/demo-flows.md) is drawn as a flowchart, with the test that covers each box.
- **Nothing is lost and nothing is done twice.** That includes webhooks delivered twice, workers crashing
  mid-job and bursts above HubSpot's rate limit, and each case is tested (below).

## What it costs per 100 leads

| Item | Per 100 leads | Notes |
|---|---|---|
| The model | **$0** on the free tiers; **≈ $0.11** at paid Gemini 3.5 Flash-Lite rates | About 1,450 input and 270 output tokens per lead (prompt, rules, schema and the message in; the lead record and three follow-up drafts out), the average of the 8 recorded sample reads (2026-12-20), at $0.30 / $2.50 per million tokens (Google's pricing page, checked 2026-11-28). Claude Haiku 5.5 at $0.10 / $0.50 would be ≈ $0.03. |
| HubSpot | $0 extra | About 3 API requests per batch of up to 100 leads. The free CRM's limit is 100 requests per 10 s, and the service stays under it. |
| Slack, Google Sheets, Gmail | $0 | Normal API use. |
| Hosting, serverless edition | $0 on free tiers | Vercel Hobby, Supabase Postgres, Upstash Redis and QStash. QStash's free 1,000 messages a day carries 1 message per lead plus 3 follow-ups, so about 250 leads a day before retries. |
| Hosting, worker edition | Your Kubernetes cluster or VM | Throughput below. |

The model cost is an estimate from the prompt size, not a billed run. The mock model is used for every test and
load run.

## Proof

| Check | Result |
|---|---|
| The same 20 leads on both editions (re-sends, cross-channel merges, a fuzzy name match, spam, Arabic, Spanish, missing fields) | Both match `fixtures/` exactly: 17 leads, 3 duplicates ignored, 9 contacts, 0 duplicate creates. Runs in CI on every push (`parity.yml`). |
| 1,000 inquiries in 10 s, one worker killed with SIGKILL halfway | 0 lost, 0 duplicated, 0 dead letters, after fixing a bug this run found (a dead worker's claim; see [load/results.md](load/results.md)). HubSpot (mock) never over 100 requests per 10 s. |
| Throughput | One worker ≈ 16 leads/s; four keep up with 50/s with lead times under 1 s. Webhooks answer in 8–27 ms (p95) whatever the backlog. Measured 2026-12-20. |
| A reply stops the follow-ups | Unit tests on both queue backends, and the browser test of the demo. |
| Helm chart on kind in CI | Installs and passes `helm test` (`kind.yml`). |
| The demo UI | Playwright runs the whole demo script, plus axe and a no-sideways-scroll check at 1440, 768, 390 and 320 px in light and dark. |

The model and HubSpot were mocks in the load tests. The mock model answers after 300–800 ms, and the mock HubSpot
returns 429s above the real limit.

## Two editions, and when to use which

**n8n edition** ([n8n/](n8n/)): one 36-node workflow. Fine for a few dozen inquiries a day, and easy for a
non-developer to change. Setup: [n8n/SETUP.md](n8n/SETUP.md). Where it stops being enough:
[n8n/WHEN-TO-MOVE-OFF-N8N.md](n8n/WHEN-TO-MOVE-OFF-N8N.md).

![The n8n workflow: three webhooks, the model, HubSpot, Slack, the sheet and three follow-ups](apps/web/public/img/n8n-canvas-light.png)

**Production edition**: for when bursts, a shared HubSpot limit or several workers make a lost or doubled lead
expensive.

| | n8n edition | Production edition |
|---|---|---|
| Same message twice | Remove Duplicates node | Unique key in Postgres |
| Same person again | HubSpot search, then create or update | Match in Postgres (email, phone, close name + company) under a lock; unique indexes as the hard guarantee |
| HubSpot's rate limit | Each run on its own | One budget in Redis shared by every worker, batched writes |
| One new person on two channels at the same moment | Two contacts in 10 of 10 trials ([measured](n8n/WHEN-TO-MOVE-OFF-N8N.md)) | One contact in 10 of 10 |
| A crash halfway | The run fails, alert in Slack | Finished steps are skipped on retry; every side effect goes through an outbox |
| Visibility | Execution log | OpenTelemetry traces, Prometheus metrics, a Grafana dashboard |

## How a lead flows (production edition)

1. **Intake** (`/api/intake/whatsapp|form|email`): checks the caller (WhatsApp signature, form honeypot, email
   bearer token), stores the message once, queues one job and answers. No model call on the request path.
2. **Worker** (`apps/worker`, BullMQ; or QStash callbacks on serverless) runs six steps, each recorded so a retry
   skips what finished:
   - **extract:** the model reads the message into a fixed schema; code sets the tier.
   - **dedupe:** match or create the contact.
   - **crm:** HubSpot contact and deal, batched under the shared rate budget. One Contact per person; one Deal per
     request: a message within `DEAL_GAP_DAYS` (14) of the last one updates the current Deal, a later one opens a new
     Deal linked to the same Contact. A new Deal starts in `HUBSPOT_PIPELINE`/`HUBSPOT_DEALSTAGE`; later updates
     leave the stage to the sales team.
   - **notify:** Slack, for hot leads only.
   - **schedule:** follow-ups on day 0, 2 and 5, using the three texts the model drafted in the same call that scored the
     lead. Each checks for a reply when it's due. With `FOLLOWUP_SEND_MODE=approval` (a demo board's default) nothing goes
     out until a person approves it. Approving one that is already due sends it right away.
   - **sheet:** one row per lead.
3. **Failures:** a job that fails every retry lands in the dead-letter table. Replay it from `/admin` or with
   `pnpm replay <id|--all>`.

## Run it locally

Needs Docker, Node 22 and pnpm 10. Every value in `.env.example` works locally, and with no keys at all the mock
server stands in for the model, HubSpot, Slack, Sheets, Gmail and WhatsApp.

```bash
cp .env.example .env
pnpm install
pnpm infra:up                         # Postgres, Redis, Redis REST emulator
pnpm --filter @lr/db migrate:deploy
pnpm mocks                            # mock services on :4010 (keep running)
pnpm --filter @lr/web build && cp -r apps/web/.next/static apps/web/.next/standalone/apps/web/.next/static \
  && cp -r apps/web/public apps/web/.next/standalone/apps/web/public
(cd apps/web && PORT=3000 node --env-file=../../.env .next/standalone/apps/web/server.js)   # the site + API
(cd apps/worker && pnpm start)                                                              # the worker
```

Then open http://localhost:3000.

| Command | What it does |
|---|---|
| `pnpm test` | Unit and integration tests (needs `infra:up` and `mocks`) |
| `pnpm suite --target prod` / `--target n8n` | The shared 20-lead suite against one edition (set `FOLLOWUP_UNIT_SECONDS=30` for web and worker) |
| `pnpm race --target prod` / `--target n8n` | One new person on two channels at the same moment, 10 times; counts the contacts made |
| `pnpm --filter @lr/web e2e` | Playwright + axe against the running site |
| `pnpm load:all` | All five load runs with k6 and Docker workers, then verification |
| `pnpm obs:up` | Jaeger (:16687), Prometheus (:9092) and Grafana (:3031) |
| `pnpm n8n:up && pnpm n8n:setup` | The n8n edition on :5678 |
| `pnpm n8n:record` / `pnpm n8n:screenshot` | Record one run of the n8n edition to `n8n/run-recording.json`; screenshot its canvas for the site |

## Deploy

- **Kubernetes:** the Helm chart in [deploy/helm/lead-router](deploy/helm/lead-router) runs web, workers, mocks,
  and optionally its own Postgres and Redis. It also ships migrations as init containers, the Grafana dashboard
  and a `helm test` smoke test. `values-kind.yaml` is what CI installs.
- **Images:** `deploy/docker/{web,worker,mocks}.Dockerfile`, distroless and non-root.
- **Serverless (Vercel + QStash):** `apps/web` on Vercel, with `QUEUE_BACKEND=qstash` (each job is a signed
  callback to `/api/jobs/<name>`), `REDIS_CLIENT=rest` (the shared Upstash database over its REST API) and
  Postgres in the `lead_router` schema. `apps/web/vercel.json` adds a nightly cron that removes demo boards idle for
  a day and runs the sweeper.

**Deploying to Vercel** (what was run for the live demo):
1. `node packages/db/scripts/migrate-remote.mjs <env file> <URL variable>`: pg_trgm in `extensions`, then
   `prisma migrate deploy` into `lead_router`. TLS is verified against Supabase's pinned root
   (`packages/db/supabase-root-2021.pem`, also used by the app's client).
2. `pnpm exec tsx scripts/vercel-setup.ts [https://<production domain>]`: creates the project (root `apps/web`) and
   sets its production variables from the sibling projects' env files and this app's own `.env.prod` (made on the
   first run). Run it again with the domain once it is known, for `PUBLIC_BASE_URL`.
3. Deploy from a clean export of the repo's files, so nothing ignored (`.env*`) is uploaded: copy
   `git ls-files --cached --others --exclude-standard` to a folder, put the project link in its `.vercel/`, then
   `npx vercel@69 deploy --prod`. `.vercelignore` blocks `.env*` as a second lock.

The database URL is Supabase's session pooler (port 5432): the transaction pooler may drop the `search_path`
startup option that the raw SQL and the trigram match rely on.

**The public demo's guards** (on whenever `VERCEL_ENV` or `DEPLOY_ENV=public` is set):
- A new visitor passes Cloudflare Turnstile once, before their board exists. A cookie only counts if the server made
  that board, so a hand-made cookie can't skip the check.
- Per network, per hour: 60 actions, 20 new boards, 30 sample messages and 10 messages of the visitor's own.
- One daily model budget for the whole app (`DAILY_LLM_CALLS`, default 300). The sample messages and "Reply as
  lead" replay answers recorded from Gemini (`pnpm record:ai`, in `fixtures/recordings/extract.json`), so they cost
  nothing while the board's rules are the defaults. The visitor's own text, and any sample under rules the visitor
  edited, calls the live model (after the same bot check) and is refused once the budget is spent.
- `OUTBOUND=record`: nothing leaves the app. The CRM is the `CrmMirror` table, and alerts, sheet rows and
  follow-ups are only recorded. The board says so.
- If the limits can't be checked (Redis down), the demo pauses rather than letting requests through.
- Demo boards on QStash queue no delayed follow-up jobs (each would use the shared daily quota). The day-0
  follow-up goes at once (on Require approval, the moment it is approved) and "Skip ahead" sends the rest.

A public deploy refuses to start with any local default: the sandbox header, open metrics, the example secrets, a
missing `INTAKE_TOKEN`, `CRON_SECRET`, `ADMIN_TOKEN` or `TURNSTILE_SECRET_KEY`, `OUTBOUND` other than `record`, or
the mock model. The form intake also needs `INTAKE_TOKEN` there, so no one can spend the model budget through it.

## Handover

**Change how leads are scored and how follow-ups are written:** the scoring and writing rule lists
(`DEFAULT_SCORING_RULE_LIST` and `DEFAULT_WRITING_RULES` in `packages/core/src/prompt.ts`; a demo board keeps its own
copy, edited on the Rules tab). `FOLLOWUP_SEND_MODE=auto|approval` sets whether follow-ups outside the demo wait for a
person; demo boards start on approval. The tier thresholds are in `packages/core/src/tier.ts`. The prompt itself is
`packages/core/prompt/extract.md`; change `PROMPT_VERSION` with it, then run `pnpm n8n:build` so the n8n
edition gets the same prompt.

**Connect the real services** (all are `.env` changes; keys go in `.env`, never in the repo):

| Service | Settings | Also needed |
|---|---|---|
| Model | `AI_MODE=live`, `LLM_CHAIN`, `GOOGLE_API_KEY`, `NVIDIA_API_KEY` | Tried in order; a failing model falls through to the next |
| HubSpot | `CRM_MODE=hubspot`, `HUBSPOT_TOKEN` (private app or service key: contacts and deals read/write, their schemas read/write), `HUBSPOT_CURRENCIES` (default `USD`) | `pnpm hubspot:setup` creates the `lr_*` fields and prints the pipeline and stage ids; `pnpm hubspot:check` sends 5 fake messages and checks what lands (`--cleanup` archives them); `pnpm real:check` does the same with the real Slack and Sheet too |
| Slack | `SLACK_MODE=real`, `SLACK_BOT_TOKEN` (scopes `chat:write` and `channels:history`), `SLACK_CHANNEL_ID` | Invite the bot to the channel. Without `channels:history` a retried alert can't check whether it was already posted, so it waits instead of risking a double post |
| Google Sheets, Gmail | `SHEETS_MODE=real`, `GMAIL_MODE=real`, OAuth client + `pnpm google:auth` | A refresh token from an OAuth app in "Testing" expires after about 7 days |
| WhatsApp | `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, and `FOLLOWUP_MODE=real` to send follow-ups | Point Meta's webhook at `/api/intake/whatsapp` |

**Run it day to day:**
- `/admin` (needs `ADMIN_TOKEN`) lists dead letters with Replay and shows the last 7 days' counts.
- Grafana shows queue depth, lead time, HubSpot requests against the limit, and dead letters.
- The scheduled GitHub workflow (`scheduled.yml`) polls Gmail every 15 minutes, sweeps missed follow-ups hourly and
  checks health. It needs the repository variable `LR_BASE_URL` and the secret `CRON_SECRET`.

## Not tested, and differences from the brief

- **The model chain is not the brief's Claude Haiku.** It uses the same free chain as the sibling demos: Gemini
  3.5 Flash-Lite, then NVIDIA Nemotron. Haiku can go in `LLM_CHAIN` through OpenRouter as a config change
  (`openrouter:` plus OpenRouter's model id, with `OPENROUTER_API_KEY`). That path is not tested.
- **HubSpot was checked on a real free account (21 Dec 2026), not under load.** `pnpm hubspot:check` passed all 13
  checks. That run found three things the mock had hidden, now fixed and copied into the mock: an update's reply
  leaves out the id property unless it is sent, so a second Deal went unlinked; a currency the account hasn't turned
  on is refused (now kept in the description); an email on a reserved domain such as `.example` fails the whole
  batch (now retried without that email, which stays in `lr_email`). A Deal with no stage is accepted but shows on no
  board, so every new Deal gets one, in the n8n edition too.
- **Slack and the Google Sheet were checked the same way (21 Dec 2026).** `pnpm real:check` runs the 5 messages
  through the whole pipeline with the real Slack and Sheet as well, and reads the alerts and rows back. It took two
  runs. In the first, the 3 hot messages each posted one Slack alert and the other two posted none, but reading the
  alerts back failed: the bot lacks `channels:history`, which the check before a retry also needs (now documented in
  `.env.example`). The second, with the real Sheet and no Slack, passed all 14 checks, with 5 of 5 rows read back. So
  `pnpm real:check` has not passed end to end yet, and the check before a Slack retry is untested on the real API.
  It also found the alert text ran the need into "Budget" without a full stop (fixed in both editions).
- **Not run against real WhatsApp.** No account exists yet; the mock follows Meta's documented request shapes.
- **Load tests:** one machine, at most 4 workers and 100 requests per second, with the mock model. The QStash
  backend and more than one web process were not load-tested.
- **Real follow-up sending:** with `FOLLOWUP_MODE=real`, only recipients on `FOLLOWUP_REAL_ALLOWLIST` get a
  message; anyone else's follow-up is stopped before any request. Tested with a stand-in sender, not real WhatsApp.
- **The Grafana "Peak workers" panel** counts the worker-only `lr_worker_up` gauge, so it no longer depends on the
  scrape job's name. The worker's `/metrics` shows the gauge; the panel's query was not run against Prometheus, and the chart ships no
  Prometheus, so a cluster scrape was not tried either.
- **The public guards** are tested locally (unit tests with Cloudflare's test keys, and a browser run in public
  mode) and on the live site from outside (a send without the bot check or with a made-up cookie is refused, the
  cron needs its secret, the form intake its token, unsigned job calls are refused). A sample lead was sent on the
  live site from a real Chrome on 2026-12-14: the bot check passed, QStash called back and all six steps finished.
  Not tried on the live site: "Skip ahead", "Reply as lead", free text with the live model, and the nightly cleanup
  running on its own schedule. Headless browsers fail Cloudflare's bot check, so automated browser tests can't run
  against the live site.
- **The scheduled GitHub workflow** is not switched on for the live site (no `LR_BASE_URL`): its Gmail poll would
  fail there, since Gmail isn't connected.
- **Run `pnpm test` with no worker running.** The tests share the database with any local worker, whose HubSpot
  batch loop then claims the tests' outbox rows and makes the tracing and 429 tests fail now and then. CI runs the
  tests before it starts a worker.
- **The browser tests need the internet:** a new board's first action waits for Cloudflare's bot check (its test keys
  locally). On a poor connection, start the web app with `NEXT_PUBLIC_TURNSTILE_TEST=` to leave the check out.

More: [DESIGN.md](DESIGN.md) (the UI's design system) and [PRODUCT.md](PRODUCT.md) (who the site is for).
