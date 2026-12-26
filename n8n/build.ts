// Builds the n8n edition's workflows from the shared sources, so they can't drift from the production edition:
//   - the matching rules (n8n/code/lib.js, checked against packages/core by suite/test/n8n-lib.test.ts)
//   - the two system prompts (packages/core/prompt/extract.md and drafts.md, with the default rules)
//   - the output schemas (generated from the zod LeadReply and DraftsReply schemas)
// Node parameters follow this n8n version's own node definitions (n8n 2.16.1, read from /types/nodes.json).
//
//   pnpm n8n:build [--creds .tmp/n8n-creds.json]   -> n8n/lead-router.workflow.json, n8n/error.workflow.json
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { DraftsReply, draftsPrompt, LeadReply, SHEET_COLUMNS, systemPrompt } from "@lr/core";

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const LIB = readFileSync(here("./code/lib.js"), "utf8").replace(/^export /gm, "");
const SYSTEM = systemPrompt();
const SCHEMA = JSON.stringify(z.toJSONSchema(LeadReply), null, 2);
const DRAFTS_SCHEMA = JSON.stringify(z.toJSONSchema(DraftsReply), null, 2);

// Credentials are made by n8n/setup.ts; their ids are local to one n8n install. Without the file, names only.
const credsFile = process.argv.includes("--creds") ? process.argv[process.argv.indexOf("--creds") + 1]! : here("../.tmp/n8n-creds.json");
const creds: Record<string, { id: string; name: string }> = existsSync(credsFile) ? JSON.parse(readFileSync(credsFile, "utf8")) : {};
const cred = (key: string, name: string) => creds[key] ?? { id: key, name };
const HUBSPOT = { httpHeaderAuth: cred("hubspot", "HubSpot private app token") };
const SLACK = { httpHeaderAuth: cred("slack", "Slack bot token") };

type Node = { id: string; name: string; type: string; typeVersion: number; position: [number, number]; parameters: Record<string, unknown>; credentials?: Record<string, unknown>; webhookId?: string; alwaysOutputData?: boolean; onError?: string; retryOnFail?: boolean; maxTries?: number; waitBetweenTries?: number };
const nodes: Node[] = [];
const connections: Record<string, { main?: { node: string; type: string; index: number }[][]; [k: string]: unknown }> = {};
let n = 0;
const uuid = (i: number) => `5e1d0000-0000-4000-8000-${String(i).padStart(12, "0")}`;

function add(name: string, type: string, typeVersion: number, position: [number, number], parameters: Record<string, unknown>, extra: Partial<Node> = {}): string {
  // n8n draws the two LLM boxes wider than the rest, so everything after each one moves right to keep labels apart.
  const x = position[0] + (position[0] >= 1320 ? 80 : 0) + (position[0] >= 4400 ? 80 : 0);
  nodes.push({ id: uuid(++n), name, type, typeVersion, position: [x, position[1]], parameters, ...extra });
  return name;
}
function link(from: string, to: string, output = 0) {
  const c = (connections[from] ??= { main: [] });
  const main = (c.main ??= []);
  while (main.length <= output) main.push([]);
  main[output]!.push({ node: to, type: "main", index: 0 });
}
function linkAi(from: string, to: string, kind: "ai_languageModel" | "ai_outputParser") {
  const c = (connections[from] ??= {});
  (c[kind] as unknown[] | undefined) ?? (c[kind] = [[]]);
  (c[kind] as { node: string; type: string; index: number }[][])[0]!.push({ node: to, type: kind, index: 0 });
}
const code = (body: string) => ({ mode: "runOnceForAllItems", language: "javaScript", jsCode: `${LIB}\n// ---- node ----\n${body.trim()}\n` });
const plainCode = (body: string) => ({ mode: "runOnceForAllItems", language: "javaScript", jsCode: body.trim() + "\n" });
const http = (method: string, url: string, body?: string, auth?: "hubspot" | "slack") => ({
  method, url,
  ...(auth ? { authentication: "genericCredentialType", genericAuthType: "httpHeaderAuth" } : {}),
  ...(body ? { sendBody: true, contentType: "json", specifyBody: "json", jsonBody: body } : {}),
  options: {},
});
const ifTrue = (expr: string) => ({
  conditions: {
    options: { caseSensitive: true, leftValue: "", typeValidation: "strict", version: 3 },
    conditions: [{ id: uuid(900 + n), leftValue: expr, rightValue: "", operator: { type: "boolean", operation: "true", singleValue: true } }],
    combinator: "and",
  },
  options: {},
});
const env = (k: string) => `$env.${k}`;

// ---------- 1. Intake: three webhooks, each normalized to one message shape, answered fast ----------
const hook = (name: string, path: string, y: number, options: Record<string, unknown> = {}) =>
  add(name, "n8n-nodes-base.webhook", 2.1, [0, y], { httpMethod: "POST", path, responseMode: "responseNode", options }, { webhookId: uuid(100 + n) });

const finish = `
function finish(m) {
  const leadId = m.channel + ":" + m.externalId;
  return { ok: true, leadId, msg: m, userPrompt: userPrompt(m) };
}`;

link(hook("Form webhook", "lr/form", 0), add("Normalize form", "n8n-nodes-base.code", 2, [220, 0], code(`${finish}
const p = $input.first().json.body;
if (!p || !p.formId || !p.message || p.website) return [{ json: { ok: false, status: 400 } }]; // website = honeypot
const m = { channel: "form", externalId: String(p.formId), from: { name: p.name || undefined, email: p.email || undefined, phone: p.phone || undefined },
  body: String(p.message).slice(0, 4000), receivedAt: p.receivedAt || new Date().toISOString() };
return [{ json: finish(m) }];`)));

link(hook("WhatsApp webhook", "lr/whatsapp", 200, { rawBody: true }), add("Verify + normalize WhatsApp", "n8n-nodes-base.code", 2, [220, 200], code(`${finish}
// Meta signs the raw bytes: X-Hub-Signature-256 = "sha256=" + HMAC-SHA256(app secret, raw body).
const crypto = require("crypto");
const item = $input.first();
const raw = item.binary && item.binary.data ? (await this.helpers.getBinaryDataBuffer(0, "data")).toString("utf8") : JSON.stringify(item.json.body);
const sent = item.json.headers["x-hub-signature-256"] || "";
const want = "sha256=" + crypto.createHmac("sha256", ${env("LR_WHATSAPP_APP_SECRET")}).update(raw).digest("hex");
if (Buffer.byteLength(sent) !== want.length || !crypto.timingSafeEqual(Buffer.from(sent), Buffer.from(want))) return [{ json: { ok: false, status: 401 } }];
const out = [];
for (const e of item.json.body.entry || []) for (const c of e.changes || []) {
  const v = c.value || {};
  for (const msg of v.messages || []) {
    if (msg.type !== "text" || !msg.text || !msg.text.body) continue;
    const contact = (v.contacts || []).find((x) => x.wa_id === msg.from);
    out.push({ json: finish({ channel: "whatsapp", externalId: msg.id, from: { name: (contact && contact.profile.name) || undefined, phone: msg.from },
      body: msg.text.body.slice(0, 4000), receivedAt: new Date(Number(msg.timestamp) * 1000).toISOString() }) });
  }
}
return out.length ? out : [{ json: { ok: true, skip: true } }]; // status updates etc.: acknowledged, nothing to do`)));

link(hook("Email webhook", "lr/email", 400), add("Normalize email", "n8n-nodes-base.code", 2, [220, 400], code(`${finish}
const p = $input.first().json.body;
if (!p || !p.id || !p.from || !p.from.email || !p.text) return [{ json: { ok: false, status: 400 } }];
const m = { channel: "email", externalId: String(p.id), from: { name: p.from.name || undefined, email: p.from.email },
  body: String(p.text).slice(0, 4000), receivedAt: p.receivedAt || new Date().toISOString() };
return [{ json: finish(m) }];`)));

const ack = add("Answer the webhook", "n8n-nodes-base.respondToWebhook", 1.5, [440, 200], {
  respondWith: "json", responseBody: "={{ JSON.stringify({ ok: $json.ok, leadId: $json.leadId ?? null }) }}",
  options: { responseCode: "={{ $json.ok ? 200 : ($json.status ?? 400) }}" },
});
for (const s of ["Normalize form", "Verify + normalize WhatsApp", "Normalize email"]) link(s, ack);

const valid = add("Real messages only", "n8n-nodes-base.code", 2, [660, 200], plainCode(`return $input.all().filter((i) => i.json.ok && !i.json.skip);`));
link(ack, valid);
// ---------- 2. Idempotency: a message id seen before is dropped (n8n keeps the history in its database) ----------
const seen = add("Drop repeats", "n8n-nodes-base.removeDuplicates", 2, [880, 200], {
  operation: "removeItemsSeenInPreviousExecutions", logic: "removeItemsWithAlreadySeenKeyValues", dedupeValue: "={{ $json.leadId }}", options: {},
});
link(valid, seen);

// ---------- 3. AI: read the message into a lead record ----------
const chain = add("Read the lead (LLM)", "@n8n/n8n-nodes-langchain.chainLlm", 1.9, [1100, 200], {
  promptType: "define", text: "={{ $json.userPrompt }}", hasOutputParser: true,
  messages: { messageValues: [{ type: "SystemMessagePromptTemplate", message: SYSTEM }] },
}, { onError: "continueRegularOutput", retryOnFail: true, maxTries: 3, waitBetweenTries: 5000 }); // still no answer: it goes on unread (next node)
link(seen, chain);
linkAi(add("Model", "@n8n/n8n-nodes-langchain.lmChatOpenAi", 1.3, [1040, 420], {
  model: { __rl: true, mode: "id", value: `={{ ${env("LR_LLM_MODEL")} }}` },
  responsesApiEnabled: false,
  options: { temperature: 0, timeout: 30000, maxRetries: 2 }, // endpoint: the credential's URL (see n8n/setup.ts)
}, { credentials: { openAiApi: cred("llm", "LLM (OpenAI-compatible)") } }), chain, "ai_languageModel");
linkAi(add("Lead schema", "@n8n/n8n-nodes-langchain.outputParserStructured", 1.3, [1180, 420], { schemaType: "manual", inputSchema: SCHEMA }), chain, "ai_outputParser");

// ---------- 4. Tier in code, then find who this is ----------
const tier = add("Tier + identity", "n8n-nodes-base.code", 2, [1320, 200], code(`
const out = [];
for (const [i, item] of $input.all().entries()) {
  // The AI's answer is checked against the message before anything acts on it; no answer still makes a lead to read.
  const { reading: x, review } = item.json.output ? checkReading($("Drop repeats").all()[i].json.msg, item.json.output) : unreadReading($("Drop repeats").all()[i].json.msg);
  const check = review.map((r) => r.note).join(" ");
  const src = $("Drop repeats").all()[i].json;
  const who = identityOf(src.msg, x);
  const t = tierOf(x);
  // One search finds every candidate: exact email or phone, or the same company / company email domain (for the fuzzy rule).
  const filterGroups = [];
  if (who.email) filterGroups.push({ filters: [{ propertyName: "lr_email", operator: "EQ", value: who.email }] });
  if (who.phone) filterGroups.push({ filters: [{ propertyName: "lr_phone_e164", operator: "EQ", value: who.phone }] });
  if (who.company) filterGroups.push({ filters: [{ propertyName: "lr_company_norm", operator: "EQ", value: who.company }] });
  const domain = companyDomain(who.email);
  if (domain) filterGroups.push({ filters: [{ propertyName: "lr_domain", operator: "EQ", value: domain }] });
  out.push({ json: { ...src, x, tier: t, check, who, search: { filterGroups: filterGroups.length ? filterGroups : [{ filters: [{ propertyName: "lr_key", operator: "EQ", value: "-" }] }],
    properties: ["lr_key", "lr_email", "lr_phone_e164", "lr_name_norm", "lr_company_norm", "lr_domain", "firstname", "company"], limit: 100 } } });
}
return out;`));
link(chain, tier);

const spam = add("Spam?", "n8n-nodes-base.if", 2.3, [1540, 200], ifTrue(`={{ $json.tier === "spam" }}`));
link(tier, spam);

const search = add("Find candidates in HubSpot", "n8n-nodes-base.httpRequest", 4.4, [1760, 300],
  http("POST", `={{ ${env("LR_HUBSPOT_BASE_URL")} }}/crm/v3/objects/contacts/search`, "={{ JSON.stringify($json.search) }}", "hubspot"), { credentials: HUBSPOT });
link(spam, search, 1);

const match = add("Match or new contact", "n8n-nodes-base.code", 2, [1980, 300], code(`
const t = $("Tier + identity").first().json;
const results = $input.first().json.results || [];
const candidates = results.map((r) => ({ id: r.id, key: r.properties.lr_key, emailNorm: r.properties.lr_email || null, phoneE164: r.properties.lr_phone_e164 || null,
  nameNorm: r.properties.lr_name_norm || null, companyNorm: r.properties.lr_company_norm || null, props: r.properties }));
const m = decideMatch(t.who, candidates);
const c = m ? candidates.find((c) => c.id === m.contactId) : null;
const key = c ? c.key : newContactKey(t.who);
const now = new Date().toISOString();
// Fill empty fields only: a later message never blanks what we already know.
const props = { lr_last_inbound_at: now };
const fill = (k, v) => { if (v && !(c && c.props[k])) props[k] = v; };
// HubSpot refuses a whole request over an email on a reserved domain (.example …); the address still goes in lr_email.
fill("lr_email", t.who.email); if (!/\.(example|test|invalid|localhost)$/i.test(t.who.email || "")) fill("email", t.who.email);
fill("lr_phone_e164", t.who.phone); fill("phone", t.who.phone);
fill("lr_name_norm", t.who.name); fill("firstname", t.who.displayName);
fill("lr_company_norm", t.who.company); fill("company", t.who.displayCompany);
fill("lr_domain", companyDomain(t.who.email));
if (c) props.lr_replied_at = now; // a later message from the same person is a reply: it stops the follow-ups
const b = t.x.budget;
// HubSpot refuses a Deal in a currency the account hasn't turned on: such a budget goes in the description instead.
const currencies = String($env.LR_HUBSPOT_CURRENCIES || "USD").split(",").map((s) => s.trim().toUpperCase());
const fits = !!b && (!b.currency || currencies.includes(String(b.currency).toUpperCase()));
const money = fits ? { amount: String(b.amount), ...(b.currency ? { deal_currency_code: String(b.currency).toUpperCase() } : {}) } : {};
// A Deal with no pipeline is stored but never shows on the Deals board: a new one starts in the first stage.
const stage = c ? {} : { pipeline: $env.LR_HUBSPOT_PIPELINE || "default", dealstage: $env.LR_HUBSPOT_DEALSTAGE || "appointmentscheduled" };
return [{ json: { ...t, key, isNew: !c, merged: !!c, mergedBy: m ? m.by : null,
  contactUpsert: { inputs: [{ id: key, idProperty: "lr_key", properties: props }] },
  dealUpsert: { inputs: [{ id: key, idProperty: "lr_contact_key", properties: {
    dealname: ((t.who.displayCompany || t.who.displayName || key) + " – " + t.x.need).slice(0, 200),
    ...money, ...stage, lr_tier: t.tier, lr_score: String(t.x.score),
    description: (t.x.need + (b && !fits ? " Stated budget: " + b.amount + " " + b.currency + "." : "") + (t.check ? " [Check: " + t.check + "]" : "")).trim() } }] } } }];`));
link(search, match);

const upC = add("Upsert contact", "n8n-nodes-base.httpRequest", 4.4, [2200, 300],
  http("POST", `={{ ${env("LR_HUBSPOT_BASE_URL")} }}/crm/v3/objects/contacts/batch/upsert`, "={{ JSON.stringify($json.contactUpsert) }}", "hubspot"), { credentials: HUBSPOT });
const upD = add("Upsert deal", "n8n-nodes-base.httpRequest", 4.4, [2420, 300],
  http("POST", `={{ ${env("LR_HUBSPOT_BASE_URL")} }}/crm/v3/objects/deals/batch/upsert`, `={{ JSON.stringify($("Match or new contact").first().json.dealUpsert) }}`, "hubspot"), { credentials: HUBSPOT });
const assoc = add("Link deal to contact", "n8n-nodes-base.httpRequest", 4.4, [2640, 300],
  http("PUT", `={{ ${env("LR_HUBSPOT_BASE_URL")} }}/crm/v4/objects/contacts/{{ $("Upsert contact").first().json.results[0].id }}/associations/default/deals/{{ $json.results[0].id }}`, undefined, "hubspot"), { credentials: HUBSPOT });
link(match, upC); link(upC, upD); link(upD, assoc);

// ---------- 5. Hot lead -> Slack ----------
const hot = add("Hot?", "n8n-nodes-base.if", 2.3, [2860, 300], ifTrue(`={{ $("Match or new contact").first().json.tier === "hot" || !!$("Match or new contact").first().json.check }}`));
link(assoc, hot);
const slack = add("Slack alert", "n8n-nodes-base.httpRequest", 4.4, [3080, 40],
  http("POST", `={{ ${env("LR_SLACK_BASE_URL")} }}/chat.postMessage`, `={{ JSON.stringify((() => { const t = $("Match or new contact").first().json; const b = t.x.budget;
  return { channel: $env.LR_SLACK_CHANNEL, text: ((t.check && t.x.score < 75 ? "Check this lead" : "Hot lead · " + t.x.score) + ": " + (t.who.displayName || t.key) + (t.who.displayCompany ? " (" + t.who.displayCompany + ")" : "") + " – " + t.x.need + (b ? (/[.!?]$/.test(t.x.need) ? "" : ".") + " Budget " + b.amount + " " + b.currency + "." : "") + (t.check ? "\\nCheck: " + t.check : "")).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"),
    metadata: { event_type: "lr_hot_lead", event_payload: { leadId: t.leadId, contactKey: t.key } } }; })()) }}`, "slack"), { credentials: SLACK });
link(hot, slack, 0);

// ---------- 6. The sheet row: every lead, spam included, written last ----------
const row = add("Sheet row", "n8n-nodes-base.code", 2, [3300, 200], plainCode(`
const COLUMNS = ${JSON.stringify(SHEET_COLUMNS)};
const t = $("Tier + identity").first().json;
const m = $("Match or new contact").isExecuted ? $("Match or new contact").first().json : null;
const x = t.x, b = x.budget;
const r = { leadId: t.leadId, receivedAt: t.msg.receivedAt, channel: t.msg.channel, contactKey: m ? m.key : "", merged: m ? m.merged : false, mergedBy: (m && m.mergedBy) || "",
  name: x.name || "", company: x.company || "", need: x.need, budgetAmount: b ? b.amount : "", budgetCurrency: b ? b.currency : "", timeline: x.timeline || "",
  urgency: x.urgency, language: x.language, score: x.score, tier: t.tier, reason: x.reason + (t.check ? " [Check: " + t.check + "]" : "") };
return [{ json: { values: [COLUMNS.map((c) => r[c])], isNew: !!(m && m.isNew && !m.check), m } }];`));
link(spam, row, 0); link(hot, row, 1); link(slack, row);
const append = add("Append to sheet", "n8n-nodes-base.httpRequest", 4.4, [3520, 200],
  http("POST", `={{ ${env("LR_SHEETS_BASE_URL")} }}/v4/spreadsheets/{{ $env.LR_SHEET_ID }}/values/Leads!A1:append?valueInputOption=RAW`, `={{ JSON.stringify({ values: $json.values }) }}`));
link(row, append);

// ---------- 7. Follow-ups for new contacts (never automatic for a lead someone has to check): day 0, 2, 5; stop as soon as they write again ----------
const isNew = add("New contact?", "n8n-nodes-base.if", 2.3, [3740, 200], ifTrue(`={{ $("Sheet row").first().json.isNew }}`));
link(append, isNew);
// A second, separate AI call writes the three replies: only for a new contact, from the checked facts, not the message.
// If it fails, the run goes on and each follow-up uses its built-in text.
const facts = add("Facts for the replies", "n8n-nodes-base.code", 2, [3960, 200], code(`
const m = $("Sheet row").first().json.m;
return [{ json: { facts: factsPrompt(m.who.displayName, m.x) } }];`));
link(isNew, facts);
const writer = add("Write the replies (LLM)", "@n8n/n8n-nodes-langchain.chainLlm", 1.9, [4180, 200], {
  promptType: "define", text: "={{ $json.facts }}", hasOutputParser: true,
  messages: { messageValues: [{ type: "SystemMessagePromptTemplate", message: draftsPrompt() }] },
}, { onError: "continueRegularOutput", retryOnFail: true, maxTries: 2, waitBetweenTries: 2000 });
link(facts, writer);
linkAi(add("Reply model", "@n8n/n8n-nodes-langchain.lmChatOpenAi", 1.3, [4120, 420], {
  model: { __rl: true, mode: "id", value: `={{ ${env("LR_LLM_MODEL")} }}` },
  responsesApiEnabled: false,
  options: { temperature: 0, timeout: 10000, maxRetries: 1 },
}, { credentials: { openAiApi: cred("llm", "LLM (OpenAI-compatible)") } }), writer, "ai_languageModel");
linkAi(add("Replies schema", "@n8n/n8n-nodes-langchain.outputParserStructured", 1.3, [4260, 420], { schemaType: "manual", inputSchema: DRAFTS_SCHEMA }), writer, "ai_outputParser");
const unit = `Number(${env("LR_FOLLOWUP_UNIT_SECONDS")})`;
let prev = writer, prevOut = 0, x = 4480;
for (const k of [1, 2, 3]) {
  if (k > 1) {
    const wait = add(`Wait (day ${[0, 2, 5][k - 1]})`, "n8n-nodes-base.wait", 1.1, [x, 200], { resume: "timeInterval", amount: `={{ ${[0, 2, 3][k - 1]} * ${unit} }}`, unit: "seconds" }, { webhookId: uuid(200 + k) });
    link(prev, wait, prevOut);
    const check = add(`Replied? (${k})`, "n8n-nodes-base.httpRequest", 4.4, [x + 220, 200],
      http("GET", `={{ ${env("LR_HUBSPOT_BASE_URL")} }}/crm/v3/objects/contacts/{{ encodeURIComponent($("Sheet row").first().json.m.key) }}?idProperty=lr_key&properties=lr_replied_at`, undefined, "hubspot"), { credentials: HUBSPOT });
    link(wait, check);
    const still = add(`Still waiting? (${k})`, "n8n-nodes-base.if", 2.3, [x + 440, 200], ifTrue(`={{ !$json.properties.lr_replied_at }}`));
    link(check, still);
    prev = still; prevOut = 0; x += 660;
  }
  const build = add(`Follow-up ${k}`, "n8n-nodes-base.code", 2, [x, 200], code(`
const m = $("Sheet row").first().json.m;
const wrote = $("Write the replies (LLM)").first().json.output;
const text = followupText(${k}, { displayName: m.who.displayName, followups: wrote && wrote.messages });
const base = $env.LR_FOLLOWUP_BASE_URL;
// Reply on the channel they used: WhatsApp to their number, otherwise email.
if (m.msg.channel === "whatsapp" && m.who.phone) return [{ json: { url: base + "/whatsapp/v21.0/" + ($env.LR_WHATSAPP_PHONE_NUMBER_ID || "0") + "/messages",
  body: { messaging_product: "whatsapp", to: m.who.phone.replace("+", ""), type: "text", text: { body: text } } } }];
return [{ json: { url: base + "/mail/send", body: { to: m.who.email, subject: "Re: your inquiry", text } } }];`));
  link(prev, build, prevOut);
  const send = add(`Send follow-up ${k}`, "n8n-nodes-base.httpRequest", 4.4, [x + 220, 200], http("POST", "={{ $json.url }}", "={{ JSON.stringify($json.body) }}"));
  link(build, send);
  prev = send; prevOut = 0; x += 440;
}

const workflow = (name: string, ns: Node[], conns: object, settings: object) => ({
  name, nodes: ns, connections: conns, settings, pinData: {}, active: false, meta: { templateCredsSetupCompleted: false },
  tags: [],
});

const ERROR_WF_ID = "lrErrorWorkflow01";
writeFileSync(here("./lead-router.workflow.json"), JSON.stringify({
  id: "lrLeadRouterMain01",
  ...workflow("Lead Router (n8n edition)", nodes, connections, { executionOrder: "v1", errorWorkflow: ERROR_WF_ID, saveDataSuccessExecution: "all", saveManualExecutions: true }),
}, null, 2) + "\n");

// ---------- Error workflow: any failed execution posts to the alerts channel ----------
const errNodes: Node[] = [
  { id: uuid(800), name: "On error", type: "n8n-nodes-base.errorTrigger", typeVersion: 1, position: [0, 0], parameters: {} },
  { id: uuid(801), name: "Alert in Slack", type: "n8n-nodes-base.httpRequest", typeVersion: 4.4, position: [240, 0], credentials: SLACK,
    parameters: http("POST", `={{ ${env("LR_SLACK_BASE_URL")} }}/chat.postMessage`,
      `={{ JSON.stringify({ channel: $env.LR_SLACK_ALERTS_CHANNEL, text: "Lead Router (n8n) failed at \\"" + $json.execution.lastNodeExecuted + "\\": " + $json.execution.error.message + " · execution " + $json.execution.id }) }}`, "slack") },
];
writeFileSync(here("./error.workflow.json"), JSON.stringify({
  id: ERROR_WF_ID,
  ...workflow("Lead Router (n8n edition) – errors", errNodes, { "On error": { main: [[{ node: "Alert in Slack", type: "main", index: 0 }]] } }, { executionOrder: "v1" }),
}, null, 2) + "\n");
console.log(`built n8n/lead-router.workflow.json (${nodes.length} nodes) and n8n/error.workflow.json; credentials: ${Object.keys(creds).length ? "from " + credsFile : "names only"}`);
