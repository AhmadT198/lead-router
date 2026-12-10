// The one manual check against the real services, with a fake lead: one Slack alert and/or one Sheets row.
//   pnpm real:smoke --slack     posts to SLACK_CHANNEL (the bot must be invited to it)
//   pnpm real:smoke --sheet     appends a row to SHEET_ID (after google:auth and google:sheet)
// Uses the same adapters the pipeline uses. Nothing is sent without a flag.
import { parseArgs } from "node:util";
import { SheetsMirror, SlackNotifier } from "@lr/adapters";
import { config, googleAccessToken } from "@lr/service";

const { values: a } = parseArgs({ options: { slack: { type: "boolean" }, sheet: { type: "boolean" } } });
if (!a.slack && !a.sheet) { console.log("nothing to do: pass --slack and/or --sheet"); process.exit(0); }
const c = config();
const leadId = `smoke:${new Date().toISOString()}`;

if (a.slack) {
  if (!c.SLACK_BOT_TOKEN) throw new Error("SLACK_BOT_TOKEN is not in .env");
  const slack = new SlackNotifier({ baseUrl: "https://slack.com/api", token: c.SLACK_BOT_TOKEN, channel: c.SLACK_CHANNEL, channelId: c.SLACK_CHANNEL_ID });
  const r = await slack.hotLead({ leadId, contactKey: "test.lead@example.com", name: "Test Lead (fake)", company: "Example Bakery", need: "A booking site (smoke test, not a real lead)", budget: "2000 USD", score: 88, channel: "form" });
  console.log(`slack: posted to ${c.SLACK_CHANNEL}, ts ${r.id}`);
  try { console.log(`slack: reconcile finds it: ${(await slack.alreadyPosted(leadId)) === r.id}`); }
  catch (e) { console.log(`slack: reconcile can't read the channel: ${(e as Error).message}`); }
}
if (a.sheet) {
  if (!c.SHEET_ID || c.SHEET_ID === "lead-router-mock") throw new Error("SHEET_ID is not set: run pnpm google:sheet");
  const sheet = new SheetsMirror({ baseUrl: "https://sheets.googleapis.com", sheetId: c.SHEET_ID, accessToken: googleAccessToken });
  await sheet.append({
    leadId, receivedAt: new Date().toISOString(), channel: "form", contactKey: "test.lead@example.com", merged: false, mergedBy: null, name: "Test Lead (fake)",
    company: "Example Bakery", need: "A booking site (smoke test)", budgetAmount: 2000, budgetCurrency: "USD", timeline: "next month", urgency: "medium",
    language: "en", score: 88, tier: "hot", reason: "smoke test",
  });
  console.log(`sheet: appended; reconcile finds it: ${await sheet.has(leadId)}`);
}
