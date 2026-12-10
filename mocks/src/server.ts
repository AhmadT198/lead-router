// One mock server for every outside service both editions talk to. Each answers at the path its real API uses,
// so pointing an edition at the real service only changes a base URL.
//   /llm/v1/...        OpenAI-compatible chat (deterministic)       /hubspot/crm/...   HubSpot CRM v3/v4
//   /slack/api/...     Slack Web API (chat.postMessage, history)    /sheets/v4/...     Google Sheets values
//   /whatsapp/...      WhatsApp Cloud API send                      /mail/send         outgoing email
//   /gmail/v1/...      Gmail read (profile, labels, history, messages; POST /_gmail/deliver to add one)
//   GET /_stats, POST /_reset, POST /_faults { hubspot429, llmFail, slackHistoryFail }
import Fastify from "fastify";
import { hubspotState, hubspotStats, registerHubspot } from "./hubspot";
import { registerGmail } from "./gmail";
import { llmState, registerLlm } from "./llm";

type Sent = { at: string; channel: "whatsapp" | "email"; to: string; text: string };

function freshState() {
  return {
    hubspot: hubspotState(),
    llm: llmState(),
    slack: [] as { ts: string; channel: string; text: string; metadata?: unknown }[],
    sheets: new Map<string, unknown[][]>(), // "<sheetId>!<tab>" -> rows
    followups: [] as Sent[],
    /** Fault: conversations.history answers {ok:false} (a token without channels:history). */
    slackHistoryFail: false,
  };
}

export function buildServer() {
  let state = freshState();
  const app = Fastify({ logger: false, bodyLimit: 1_000_000 });

  registerLlm(app, () => state.llm);
  registerHubspot(app, () => state.hubspot);
  registerGmail(app);

  // ---- Slack Web API ----
  app.post("/slack/api/chat.postMessage", async (req) => {
    const b = req.body as { channel: string; text?: string; blocks?: unknown; metadata?: unknown };
    const ts = `${Math.floor(Date.now() / 1000)}.${String(state.slack.length + 1).padStart(6, "0")}`;
    state.slack.push({ ts, channel: b.channel, text: b.text ?? "", metadata: b.metadata });
    return { ok: true, channel: "C0MOCKDEMO", ts, message: { text: b.text, ts } };
  });
  app.get("/slack/api/conversations.history", async () => {
    if (state.slackHistoryFail) return { ok: false, error: "missing_scope" };
    return { ok: true, messages: [...state.slack].reverse().map((m) => ({ ts: m.ts, text: m.text, metadata: m.metadata })) };
  });

  // ---- Google Sheets values (append + read) ----
  const tab = (range: string) => range.split("!")[0]!.replace(/^'|'$/g, "");
  app.post("/sheets/v4/spreadsheets/:id/values/:range", async (req, reply) => {
    const { id, range } = req.params as { id: string; range: string };
    if (!range.endsWith(":append")) return reply.code(404).send({ error: { message: "only :append is mocked" } });
    const key = `${id}!${tab(range.replace(/:append$/, ""))}`;
    const rows = state.sheets.get(key) ?? [];
    rows.push(...(req.body as { values: unknown[][] }).values);
    state.sheets.set(key, rows);
    return { spreadsheetId: id, updates: { updatedRows: (req.body as { values: unknown[][] }).values.length } };
  });
  app.get("/sheets/v4/spreadsheets/:id/values/:range", async (req) => {
    const { id, range } = req.params as { id: string; range: string };
    return { range, majorDimension: "ROWS", values: state.sheets.get(`${id}!${tab(range)}`) ?? [] };
  });

  // ---- Outgoing follow-ups ----
  app.post("/whatsapp/:version/:phoneId/messages", async (req) => {
    const b = req.body as { to: string; text?: { body: string } };
    state.followups.push({ at: new Date().toISOString(), channel: "whatsapp", to: b.to.startsWith("+") ? b.to : `+${b.to}`, text: b.text?.body ?? "" });
    return { messaging_product: "whatsapp", contacts: [{ input: b.to, wa_id: b.to }], messages: [{ id: `wamid.mock${state.followups.length}` }] };
  });
  app.post("/mail/send", async (req) => {
    const b = req.body as { to: string; subject?: string; text: string };
    state.followups.push({ at: new Date().toISOString(), channel: "email", to: b.to.toLowerCase(), text: b.text });
    return { id: `mail-mock-${state.followups.length}` };
  });

  // ---- Control ----
  app.get("/_health", async () => ({ ok: true }));
  app.post("/_reset", async () => { state = freshState(); return { ok: true }; });
  app.post("/_faults", async (req) => {
    const f = (req.body ?? {}) as { hubspot429?: number; llmFail?: number; llmLatencyMs?: [number, number]; slackHistoryFail?: boolean };
    if (f.slackHistoryFail !== undefined) state.slackHistoryFail = f.slackHistoryFail;
    if (f.hubspot429 !== undefined) state.hubspot.force429 = f.hubspot429;
    if (f.llmFail !== undefined) state.llm.failNext = f.llmFail;
    if (f.llmLatencyMs) state.llm.latency = f.llmLatencyMs;
    return { ok: true };
  });
  app.get("/_stats", async () => {
    const byRecipient: Record<string, number> = {};
    for (const f of state.followups) byRecipient[f.to] = (byRecipient[f.to] ?? 0) + 1;
    return {
      llm: { calls: state.llm.calls, fixtureHits: state.llm.fixtureHits },
      hubspot: hubspotStats(state.hubspot),
      slack: { messages: state.slack },
      sheets: Object.fromEntries(state.sheets),
      followups: { sent: state.followups.length, byRecipient, messages: state.followups },
    };
  });
  return app;
}
