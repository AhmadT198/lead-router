// An OpenAI-compatible chat endpoint that answers like a model would, but deterministically: for a fixture message
// it returns that fixture's extraction (looked up by the same body key the recordings use); for anything else, a
// simple rule-based reading. Both editions call it (the AI SDK's openai-compatible provider, n8n's OpenAI node),
// so "same input, same output" is something the suite can check.
import type { FastifyInstance } from "fastify";
import { bodyKey, followupText, LeadExtraction, LeadReply } from "@lr/core";
import fixtures from "../../fixtures/leads.json" with { type: "json" };
import samples from "../../fixtures/demo-samples.json" with { type: "json" };

const byKey = new Map<string, LeadExtraction>();
for (const f of [...fixtures.leads, ...samples.leads]) if ("extraction" in f && f.extraction) byKey.set(bodyKey(f.message.body), LeadExtraction.parse(f.extraction));

/** The message text between the <<< >>> markers userPrompt() puts around it (or the whole turn). */
export function messageBody(user: string): string {
  const m = user.match(/<<<\n([\s\S]*?)\n>>>/);
  return (m?.[1] ?? user).trim();
}

function meta(user: string, label: string): string | null {
  return user.match(new RegExp(`^${label}: (.+)$`, "m"))?.[1]?.trim() ?? null;
}

/** Good enough to keep the pipeline moving for messages that are not fixtures (load tests, demo free text in mock mode). */
export function ruleBased(user: string): LeadExtraction {
  const body = messageBody(user);
  const lower = body.toLowerCase();
  const spam = /(followers|crypto|guarantee page 1|seo|backlink|bit\.ly)/.test(lower);
  const money = body.match(/([$€£])\s?(\d+(?:[.,]\d+)?)\s?(k)?|(\d+(?:[.,]\d{3})*)\s?(usd|eur|gbp)/i);
  let budget: LeadExtraction["budget"] = null;
  if (money) {
    const sym = money[1] ?? "";
    const raw = (money[2] ?? money[4] ?? "0").replace(/[.,](?=\d{3}\b)/g, "").replace(",", ".");
    const amount = Number(raw) * (money[3] ? 1000 : 1);
    const currency = (money[5]?.toUpperCase()) ?? (sym === "€" ? "EUR" : sym === "£" ? "GBP" : "USD");
    if (Number.isFinite(amount)) budget = { amount, currency };
  }
  const urgent = /(asap|urgent|today|now|immediately)/.test(lower);
  const score = spam ? 1 : Math.min(95, 30 + (budget ? 30 : 0) + (urgent ? 20 : 0) + (body.length > 60 ? 10 : 0));
  return {
    name: meta(user, "sender name"), company: null, email: meta(user, "sender email"), phone: meta(user, "sender phone"),
    need: body.slice(0, 120), budget, timeline: urgent ? "ASAP" : null, urgency: urgent ? "high" : budget ? "medium" : "low",
    language: /[؀-ۿ]/.test(body) ? "ar" : "en", score, reason: "Rule-based mock reading.", isSpam: spam,
  };
}

/** The second call: three replies from the facts it was given (JSON, no message). Named after the mock, so a test can
 *  tell them from the built-in texts. Null when this isn't that call. */
export function repliesFor(user: string): { messages: string[] } | null {
  const json = user.match(/\{\s*"firstName"[\s\S]*?\n\}/)?.[0];
  if (!json || user.includes("<<<")) return null;
  const f = JSON.parse(json) as { firstName: string | null };
  return { messages: [1, 2, 3].map((n) => followupText(n, { displayName: f.firstName }).replace("– Demo Studio", "– Demo Studio (mock AI)")) };
}

export type LlmState = { calls: number; replyCalls: number; fixtureHits: number; latency: [number, number]; failNext: number; lastRequest?: unknown };
export const llmState = (): LlmState => {
  const [a = "0", b = a] = (process.env.MOCK_LLM_LATENCY_MS ?? "0").split("-");
  return { calls: 0, replyCalls: 0, fixtureHits: 0, latency: [Number(a), Number(b)], failNext: 0 };
};

type ChatBody = {
  model?: string;
  stream?: boolean;
  messages: { role: string; content: string | { type: string; text?: string }[] }[];
  tools?: { type: "function"; function: { name: string } }[];
};

export function registerLlm(app: FastifyInstance, s: () => LlmState) {
  app.post("/llm/v1/chat/completions", async (req, reply) => {
    const st = s();
    st.calls++;
    if (st.failNext > 0) { st.failNext--; return reply.code(503).send({ error: { message: "mock: model overloaded", type: "server_error" } }); }
    const [lo, hi] = st.latency;
    if (hi > 0) await new Promise((r) => setTimeout(r, lo + Math.random() * (hi - lo)));

    const b = req.body as ChatBody;
    st.lastRequest = b; // for debugging a client's request shape (GET /_llm/last)
    const text = (c: ChatBody["messages"][number]["content"]) => (typeof c === "string" ? c : c.map((p) => p.text ?? "").join(""));
    const user = text([...b.messages].reverse().find((m) => m.role === "user")?.content ?? "");
    const replies = repliesFor(user);
    const hit = replies ? undefined : byKey.get(bodyKey(messageBody(user)));
    if (hit) st.fixtureHits++;
    if (replies) st.replyCalls++;
    const record = replies ?? LeadReply.parse(hit ?? ruleBased(user));
    // LangChain's structured output parser (n8n) asks for {"output": {...}} in format instructions it appends to the
    // user turn; a real model follows them, so the mock does too.
    const wantsWrapper = /"required":\s*\["output"\]/.test(user);
    const json = JSON.stringify(wantsWrapper ? { output: record } : record);

    const tool = b.tools?.[0]?.function.name;
    const id = `chatcmpl-mock-${st.calls}`, created = Math.floor(Date.now() / 1000), model = b.model ?? "mock";
    if (b.stream) {
      // OpenAI server-sent events: a role chunk, the content in a few pieces, a finish chunk, [DONE].
      const chunk = (delta: object, finish: string | null = null) =>
        `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
      const parts: string[] = [chunk({ role: "assistant", content: "" })];
      if (tool) parts.push(chunk({ tool_calls: [{ index: 0, id: "call_mock", type: "function", function: { name: tool, arguments: json } }] }));
      else for (let i = 0; i < json.length; i += 200) parts.push(chunk({ content: json.slice(i, i + 200) }));
      parts.push(chunk({}, tool ? "tool_calls" : "stop"), "data: [DONE]\n\n");
      return reply.header("content-type", "text/event-stream").header("cache-control", "no-cache").send(parts.join(""));
    }
    const message = tool
      ? { role: "assistant", content: null, tool_calls: [{ id: "call_mock", type: "function", function: { name: tool, arguments: json } }] }
      : { role: "assistant", content: json };
    return {
      id, object: "chat.completion", created, model,
      choices: [{ index: 0, message, finish_reason: tool ? "tool_calls" : "stop" }],
      usage: { prompt_tokens: Math.ceil(user.length / 4) + 400, completion_tokens: Math.ceil(json.length / 4), total_tokens: 0 },
    };
  });
  app.get("/_llm/last", async () => s().lastRequest ?? null);
  app.get("/llm/v1/models", async () => ({ object: "list", data: [{ id: "mock", object: "model" }] }));
}
