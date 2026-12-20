// `pnpm record:timings slack|sheets`: times real calls to an outside service, through the app's own adapter, and writes the
// times to fixtures/recordings/live-timings.json. The demo shows these in place of a stand-in's milliseconds, so every
// time beside a stage comes from a real call. Prints times only, never tokens or channel names.
//
// slack: posts 5 alerts to SLACK_CHANNEL with SLACK_BOT_TOKEN (keys from .env), in the real alert's format but marked
// as a timing test, one a second (Slack allows about one post a second per channel).
// sheets: appends 5 rows to the demo sheet (SHEET_ID, Google sign-in from pnpm google:auth), each marked as a timing
// test in its name and need columns. The sign-in token is fetched once before timing, as the app caches it.
import { readFileSync, writeFileSync } from "node:fs";
import { SheetsMirror, SlackNotifier } from "@lr/adapters";
import { googleAccessToken } from "@lr/service";

const OUT = new URL("../fixtures/recordings/live-timings.json", import.meta.url).pathname;
const CALLS = 5;
const env = process.env;
const which = process.argv[2];
if (which !== "slack" && which !== "sheets") throw new Error("usage: pnpm record:timings slack|sheets");

type Timing = { calls: number; ms: number[]; medianMs: number; recordedAt: string; what: string; from: string };
const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]!; };
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

async function slack(): Promise<Timing> {
  if (!env.SLACK_BOT_TOKEN) throw new Error("SLACK_BOT_TOKEN must be set in .env");
  // The app's default channel (packages/service/src/config.ts). An unquoted "#name" in .env reads as a comment and
  // arrives empty, so the app falls back to this too; quote it in .env to post somewhere else.
  const slack = new SlackNotifier({ baseUrl: "https://slack.com/api", token: env.SLACK_BOT_TOKEN, channel: env.SLACK_CHANNEL || "#lead-router-demo" });
  const ms: number[] = [];
  for (let i = 1; i <= CALLS; i++) {
    const t0 = performance.now();
    await slack.hotLead({
      leadId: `timing-test-${Date.now()}-${i}`, contactKey: "timing-test", channel: "whatsapp", score: 90, budget: null, company: null,
      name: `Timing test ${i}/${CALLS} (not a real lead)`, need: "Lead Router is timing a real Slack post. Please ignore this message.",
    });
    ms.push(Math.round(performance.now() - t0));
    console.log(`slack post ${i}/${CALLS}: ${ms.at(-1)} ms`);
    if (i < CALLS) await sleep(1100);
  }
  return { calls: CALLS, ms, medianMs: median(ms), recordedAt: new Date().toISOString(), what: "chat.postMessage, the alert the Slack step sends", from: "a local machine, not the deployed server" };
}

async function sheets(): Promise<Timing> {
  if (!env.SHEET_ID) throw new Error("SHEET_ID is not set: run pnpm google:auth, then pnpm google:sheet");
  await googleAccessToken(); // sign in once; the app keeps the token for an hour, so it isn't part of a row's time
  const sheet = new SheetsMirror({ baseUrl: "https://sheets.googleapis.com", sheetId: env.SHEET_ID, accessToken: googleAccessToken });
  const ms: number[] = [];
  for (let i = 1; i <= CALLS; i++) {
    const t0 = performance.now();
    await sheet.append({
      leadId: `timing-test:${Date.now()}-${i}`, receivedAt: new Date().toISOString(), channel: "whatsapp", contactKey: null, merged: false, mergedBy: null,
      name: `Timing test ${i}/${CALLS} (not a real lead)`, company: null, need: "Lead Router is timing a real Sheets append. Not a lead.",
      budgetAmount: null, budgetCurrency: null, timeline: null, urgency: "low", language: "en", score: 0, tier: "timing test",
      reason: "Timing test row written by pnpm record:timings; safe to delete.",
    });
    ms.push(Math.round(performance.now() - t0));
    console.log(`sheets append ${i}/${CALLS}: ${ms.at(-1)} ms`);
    if (i < CALLS) await sleep(500);
  }
  return { calls: CALLS, ms, medianMs: median(ms), recordedAt: new Date().toISOString(), what: "values.append, the row the Sheet step adds", from: "a local machine, not the deployed server" };
}

let file: Record<string, unknown> = {};
try { file = JSON.parse(readFileSync(OUT, "utf8")); } catch { /* first run */ }
const t = which === "slack" ? await slack() : await sheets();
file = { note: "Times of real calls to outside services, written by pnpm record:timings. The demo shows them for steps a stand-in answers.", ...file, [which]: t };
writeFileSync(OUT, JSON.stringify(file, null, 2) + "\n");
console.log(`median ${t.medianMs} ms over ${t.calls} calls; wrote ${OUT.split("/").slice(-3).join("/")}`);
