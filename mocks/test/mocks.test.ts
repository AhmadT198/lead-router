import { describe, expect, it } from "vitest";
import { factsOf, factsPrompt, LeadReply, userPrompt } from "@lr/core";
import { buildServer } from "../src/server";
import fixtures from "../../fixtures/leads.json" with { type: "json" };

const auth = { authorization: "Bearer test" };

describe("mock LLM", () => {
  it("answers every fixture with its expected extraction, as text and as a tool call", async () => {
    const app = buildServer();
    for (const f of fixtures.leads) {
      if (!("extraction" in f) || !f.extraction) continue;
      const messages = [{ role: "system", content: "x" }, { role: "user", content: userPrompt(f.message) }];
      const plain = await app.inject({ method: "POST", url: "/llm/v1/chat/completions", payload: { model: "m", messages } });
      expect(JSON.parse(plain.json().choices[0].message.content), f.id).toEqual(LeadReply.parse(f.extraction));
      const tool = await app.inject({ method: "POST", url: "/llm/v1/chat/completions", payload: { model: "m", messages, tools: [{ type: "function", function: { name: "json" } }] } });
      expect(JSON.parse(tool.json().choices[0].message.tool_calls[0].function.arguments), f.id).toEqual(LeadReply.parse(f.extraction));
    }
    const stats = (await app.inject({ url: "/_stats" })).json();
    expect(stats.llm.fixtureHits).toBe(stats.llm.calls);
  });

  it("streams like OpenAI and wraps in {output} when LangChain's format instructions ask for it (n8n)", async () => {
    const app = buildServer();
    const f = fixtures.leads[0]!;
    const content = userPrompt(f.message) + '\n\nFormat instructions: {"type":"object","required":["output"]}';
    const r = await app.inject({ method: "POST", url: "/llm/v1/chat/completions", payload: { stream: true, messages: [{ role: "user", content }] } });
    expect(r.headers["content-type"]).toContain("text/event-stream");
    const events = r.body.split("\n\n").filter(Boolean).map((e) => e.replace(/^data: /, ""));
    expect(events.at(-1)).toBe("[DONE]");
    const text = events.slice(0, -1).map((e) => JSON.parse(e).choices[0].delta.content ?? "").join("");
    expect(JSON.parse(text)).toEqual({ output: LeadReply.parse(f.extraction) });
  });

  it("answers the second call with three replies, from the facts alone", async () => {
    const app = buildServer();
    const content = factsPrompt(factsOf("Sara Khan", { need: "A chatbot {with braces}", timeline: null, language: "en" }));
    const r = JSON.parse((await app.inject({ method: "POST", url: "/llm/v1/chat/completions", payload: { messages: [{ role: "user", content }] } })).json().choices[0].message.content);
    expect(r.messages).toHaveLength(3);
    expect(r.messages[1]).toMatch(/^Hi Sara,.*mock AI/);
    expect((await app.inject({ url: "/_stats" })).json().llm).toMatchObject({ calls: 1, replyCalls: 1 });
  });

  it("reads unknown messages by rule and can be told to fail", async () => {
    const app = buildServer();
    const messages = [{ role: "user", content: userPrompt({ channel: "form", body: "Need a site ASAP, budget $3k", from: {} }) }];
    const r = JSON.parse((await app.inject({ method: "POST", url: "/llm/v1/chat/completions", payload: { messages } })).json().choices[0].message.content);
    expect(r).toMatchObject({ budget: { amount: 3000, currency: "USD" }, urgency: "high", isSpam: false });
    await app.inject({ method: "POST", url: "/_faults", payload: { llmFail: 1 } });
    expect((await app.inject({ method: "POST", url: "/llm/v1/chat/completions", payload: { messages } })).statusCode).toBe(503);
  });
});

describe("mock HubSpot", () => {
  it("upserts by unique property without creating duplicates", async () => {
    const app = buildServer();
    const upsert = (props: Record<string, string>) => app.inject({
      method: "POST", url: "/hubspot/crm/v3/objects/contacts/batch/upsert", headers: auth,
      payload: { inputs: [{ id: "+15550100101", idProperty: "lr_key", properties: props }] },
    });
    expect((await upsert({ firstname: "Sara" })).json().results[0].new).toBe(true);
    expect((await upsert({ email: "sarah@x.example.com" })).json().results[0].new).toBe(false);
    const s = (await app.inject({ url: "/_stats" })).json().hubspot;
    expect(s.contacts).toHaveLength(1);
    expect(s.contacts[0]).toMatchObject({ lr_key: "+15550100101", firstname: "Sara", email: "sarah@x.example.com" });
    expect(s.duplicateCreates.contacts).toEqual([]);
    const search = await app.inject({ method: "POST", url: "/hubspot/crm/v3/objects/contacts/search", headers: auth,
      payload: { filterGroups: [{ filters: [{ propertyName: "email", operator: "EQ", value: "SARAH@x.example.com" }] }] } });
    expect(search.json().total).toBe(1);
  });

  it("refuses unauthenticated calls and enforces 100 per rolling 10 s, recording the peak", async () => {
    const app = buildServer();
    expect((await app.inject({ url: "/hubspot/account-info/v3/details" })).statusCode).toBe(401);
    const codes: number[] = [];
    for (let i = 0; i < 105; i++) codes.push((await app.inject({ url: "/hubspot/account-info/v3/details", headers: auth })).statusCode);
    expect(codes.filter((c) => c === 200)).toHaveLength(100);
    expect(codes.slice(100)).toEqual([429, 429, 429, 429, 429]);
    const s = (await app.inject({ url: "/_stats" })).json().hubspot;
    expect(s).toMatchObject({ maxPer10s: 105, rejected429: 5 });
  });

  it("can inject 429s on demand, and _reset clears everything", async () => {
    const app = buildServer();
    await app.inject({ method: "POST", url: "/_faults", payload: { hubspot429: 2 } });
    const a = await app.inject({ url: "/hubspot/account-info/v3/details", headers: auth });
    expect([a.statusCode, a.headers["retry-after"]]).toEqual([429, "1"]);
    await app.inject({ method: "POST", url: "/_reset" });
    expect((await app.inject({ url: "/hubspot/account-info/v3/details", headers: auth })).statusCode).toBe(200);
  });
});

describe("mock Slack, Sheets, follow-ups", () => {
  it("records what was sent", async () => {
    const app = buildServer();
    await app.inject({ method: "POST", url: "/slack/api/chat.postMessage", payload: { channel: "#x", text: "Hot lead", metadata: { event_type: "lead", event_payload: { leadId: "a" } } } });
    await app.inject({ method: "POST", url: "/sheets/v4/spreadsheets/S1/values/Leads!A1:append", payload: { values: [["whatsapp:wamid.F01", "x"]] } });
    await app.inject({ method: "POST", url: "/whatsapp/v21.0/123/messages", payload: { to: "15550100101", type: "text", text: { body: "hi" } } });
    await app.inject({ method: "POST", url: "/mail/send", payload: { to: "A@b.example", text: "hi" } });
    const read = await app.inject({ url: "/sheets/v4/spreadsheets/S1/values/Leads!A:A" });
    expect(read.json().values).toEqual([["whatsapp:wamid.F01", "x"]]);
    const s = (await app.inject({ url: "/_stats" })).json();
    expect(s.slack.messages).toHaveLength(1);
    expect(s.followups.byRecipient).toEqual({ "+15550100101": 1, "a@b.example": 1 });
  });
});
