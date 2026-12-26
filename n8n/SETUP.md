# Lead Router, n8n edition: setup

One n8n workflow takes leads from a web form, WhatsApp and email. It reads each one with an AI model, finds or
creates the contact and deal in HubSpot, alerts Slack about hot leads, writes every lead to a Google Sheet, and
follows up on day 0, 2 and 5. Follow-ups stop as soon as the lead writes again.

Files:
- `lead-router.workflow.json` is the main workflow (40 nodes).
- `error.workflow.json` posts to a Slack alerts channel when any run fails.
- `build.ts` generates both files from the shared rules (`code/lib.js`), prompt and schema. Don't edit the JSON by
  hand; edit the sources and rebuild.

Tested with **n8n 2.16.1** (self-hosted, Docker).

## 1. Run n8n

```bash
cp .env.example .env               # then fill in what you use (see below)
pnpm infra:up && pnpm n8n:up        # Postgres + n8n on http://localhost:5678
```

Create the owner account in the browser the first time, and put the same email and password in `.env` as
`N8N_OWNER_EMAIL` / `N8N_OWNER_PASSWORD`.

## 2. Import, with credentials

```bash
pnpm mocks          # optional: fake LLM, HubSpot, Slack, Sheets and WhatsApp on :4010, so nothing real is called
pnpm n8n:setup      # creates the 3 credentials, builds, imports and publishes both workflows
pnpm n8n:setup --real   # the same, but with the real Gemini key and Slack token from .env
```

To import by hand instead (Workflows → Import from file), create these credentials first and select them in the
nodes that show a warning:

| Credential | Type | Value |
|---|---|---|
| LLM (OpenAI-compatible) | OpenAI | API key + **Base URL**. Gemini: `https://generativelanguage.googleapis.com/v1beta/openai`; OpenAI: leave the default |
| HubSpot private app token | Header Auth | Name `Authorization`, value `Bearer <private app token>` |
| Slack bot token | Header Auth | Name `Authorization`, value `Bearer xoxb-…` |

The model's endpoint comes from the credential's Base URL. The model node's own "Base URL" option is not used.

## 3. Environment (n8n container)

The workflow reads these with `$env` (compose sets them; mocks by default):

| Variable | What |
|---|---|
| `LR_LLM_MODEL` | Model id, e.g. `gemini-3.5-flash-lite` (`mock` for the mock server) |
| `LR_HUBSPOT_BASE_URL` | `https://api.hubapi.com` for real HubSpot |
| `LR_HUBSPOT_CURRENCIES` | Currencies your HubSpot account has turned on (default `USD`). A budget in any other goes in the Deal's description |
| `LR_HUBSPOT_PIPELINE`, `LR_HUBSPOT_DEALSTAGE` | Where a new Deal starts (defaults `default`, `appointmentscheduled`; `pnpm hubspot:setup` prints your account's) |
| `LR_SLACK_BASE_URL` | `https://slack.com/api` |
| `LR_SLACK_CHANNEL`, `LR_SLACK_ALERTS_CHANNEL` | Where hot leads and failures go (invite the bot to both) |
| `LR_SHEETS_BASE_URL`, `LR_SHEET_ID` | `https://sheets.googleapis.com` and the spreadsheet id (a tab named `Leads`) |
| `LR_FOLLOWUP_BASE_URL` | Where follow-ups are sent (WhatsApp Cloud API / your mail sender) |
| `LR_FOLLOWUP_UNIT_SECONDS` | One "day" in seconds: `86400` in real use, `30` in the test suite |
| `LR_WHATSAPP_APP_SECRET` | Your Meta app secret. Signatures of incoming WhatsApp webhooks are checked with it |
| `NODE_FUNCTION_ALLOW_BUILTIN=crypto` | Needed for the signature check |

HubSpot needs custom contact and deal properties (`lr_key`, `lr_contact_key` and the rest). `pnpm hubspot:setup`
creates all of them in your account; it is safe to run again.

For real Google Sheets, switch the **Append to sheet** node to the Google Sheets node, or give it a Google OAuth2
credential. The URL and body already follow the Sheets API.

## 4. Webhooks

| Channel | URL | Body |
|---|---|---|
| Web form | `POST /webhook/lr/form` | `{ formId, name, email, phone, message }`; `formId` made once per page load |
| WhatsApp | `POST /webhook/lr/whatsapp` | Meta's webhook payload, `X-Hub-Signature-256` required |
| Email | `POST /webhook/lr/email` | `{ id, from: { name, email }, subject, text }` (from a Gmail Trigger or your mail service) |

Each one answers right away (200, or 401 for a bad WhatsApp signature). The AI work happens after the answer.

## 5. Change how leads are scored

Open **Read the lead (LLM)** → System message. The last section, "Business qualification rules", is the part to
edit: what makes a strong or weak lead for this business, and the default currency. Scores of 75 and above are
"hot" (Slack alert); 40 to 74 are "warm". The thresholds are in `HOT_AT` / `WARM_AT` at the top of the Code nodes,
or in `code/lib.js` before you rebuild.

The follow-ups are written by a second AI node, **Write the replies (LLM)**, only for new contacts and from the checked facts,
not the message. Its System message ends with "Writing rules": edit those to change the tone or the signature. If that
node fails, each follow-up uses a short built-in English text.

## 6. When the AI is wrong or silent

The **Tier + identity** node checks each answer against the message (the same rules as the production edition). A lead it
marks gets a Slack message starting "Check this lead" with the reason, the same note in HubSpot and the sheet, and **no
automatic follow-ups**: write to them yourself. If the model doesn't answer after 3 tries, the lead goes on unread, marked
the same way. A message filtered as spam only gets its sheet row; there is no "Not spam" button in this edition.

## 7. Check it

```bash
pnpm suite --target n8n --unit 30   # with LR_FOLLOWUP_UNIT_SECONDS=30: the shared 20-lead suite, about 4 minutes
```
