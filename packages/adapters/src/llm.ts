// Reading a message into a lead record with a chain of models (the free tiers first, like the sibling demos).
// Pattern from ask-your-data (src/core/llm/chain.ts): one required tool call, its input validated by zod.
// Only a service problem (quota, outage, timeout, an unusable reply) moves on to the next model; a valid answer is
// never retried elsewhere to get a nicer one.
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { APICallError, generateText, tool, type LanguageModel } from "ai";
import { DraftsReply, draftsPrompt, factsPrompt, LeadReply, systemPrompt, userPrompt, type DraftFacts, type InboundMessage, type LeadExtraction, type Llm, type PromptRules, type TokenUsage } from "@lr/core";

export class ModelFailure extends Error {}
export class AiUnavailable extends Error {
  constructor(readonly tried: { spec: string; why: string }[]) { super(`No model could answer (${tried.map((t) => `${t.spec}: ${t.why}`).join("; ")})`); }
}

export type Keys = {
  google?: string; nvidia?: string; openrouter?: string; mockBaseUrl?: string;
  /** Gemini through Google Cloud (billed): signs in with the service-account file GOOGLE_APPLICATION_CREDENTIALS names. */
  vertex?: { project: string; location: string };
};

/** One provider per project, so its access token is reused. Loaded on first use: only a billed run needs the package. */
const vertexProviders = new Map<string, Promise<(id: string) => LanguageModel>>();
function vertex(v: { project: string; location: string }) {
  const key = `${v.project}/${v.location}`;
  let p = vertexProviders.get(key);
  if (!p) vertexProviders.set(key, (p = import("@ai-sdk/google-vertex").then((m) => m.createGoogleVertex(v))));
  return p;
}

/** "provider:model", e.g. google:gemini-3.5-flash-lite, vertex:gemini-3.5-flash-lite, nvidia:nvidia/nemotron-3.5-lightning-30b-a3b, mock:mock. */
export async function model(spec: string, k: Keys): Promise<LanguageModel> {
  const i = spec.indexOf(":");
  const provider = spec.slice(0, i), id = spec.slice(i + 1);
  if (provider === "google") return createGoogleGenerativeAI({ apiKey: k.google ?? "" })(id);
  if (provider === "vertex") {
    if (!k.vertex?.project) throw new Error("vertex: set GOOGLE_VERTEX_PROJECT and GOOGLE_APPLICATION_CREDENTIALS");
    return (await vertex(k.vertex))(id);
  }
  if (provider === "nvidia") return createOpenAICompatible({ name: "nvidia", baseURL: "https://integrate.api.nvidia.com/v1", apiKey: k.nvidia ?? "" })(id);
  if (provider === "openrouter") return createOpenAICompatible({ name: "openrouter", baseURL: "https://openrouter.ai/api/v1", apiKey: k.openrouter ?? "" })(id);
  if (provider === "mock") return createOpenAICompatible({ name: "mock", baseURL: `${k.mockBaseUrl ?? "http://localhost:4010"}/llm/v1`, apiKey: "mock-key" })(id);
  throw new Error(`unknown model provider: ${provider}`);
}

export function isServiceError(e: unknown): boolean {
  if (e instanceof ModelFailure) return true;
  if (APICallError.isInstance(e)) {
    if (e.statusCode === 400 && /API[_ ]?KEY[_ ]?INVALID|API key not valid/i.test(`${e.message} ${e.responseBody ?? ""}`)) return true;
    return e.statusCode === undefined || [401, 403, 404, 408, 429].includes(e.statusCode) || e.statusCode >= 500;
  }
  const name = (e as { name?: string })?.name ?? "";
  if (/^(AbortError|TimeoutError|AI_RetryError|AI_NoContentGeneratedError|AI_NoOutputGeneratedError|AI_ToolChoiceViolationError|AI_NoSuchToolError|AI_InvalidToolInputError|AI_InvalidResponseDataError|AI_JSONParseError|AI_TypeValidationError)$/.test(name)) return true;
  return /fetch failed|ECONNRESET|ETIMEDOUT|ENOTFOUND|ECONNREFUSED|Cannot connect/i.test(String((e as Error)?.message ?? ""));
}

const recordLead = tool({
  description: "Record the lead read from the message. Every field is required; use null for anything not stated.",
  inputSchema: LeadReply,
});
const writeReplies = tool({ description: "Record the three messages, in order.", inputSchema: DraftsReply });
/** Shorter than a reading: without the replies the lead still goes on, with the built-in texts. */
const DRAFT_TIMEOUT_MS = 10_000;

export type ChainOptions = { keys: Keys; specs: string[]; timeoutMs?: number; beforeCall?: () => Promise<void> };

/** Models sometimes write the word "null" (or "") into an optional field instead of null: read those as null. */
const OPTIONAL_TEXT = ["name", "company", "email", "phone", "timeline"] as const;
export function nullWords(x: LeadExtraction): LeadExtraction {
  const out = { ...x };
  for (const k of OPTIONAL_TEXT) { const v = out[k]; if (typeof v === "string" && /^(null|none|n\/a|)$/i.test(v.trim())) out[k] = null; }
  return out;
}

export class ChainLlm implements Llm {
  constructor(private o: ChainOptions) {}

  /** Asks each model in turn. Only a service problem moves on to the next one. */
  private async ask<T>(call: (m: LanguageModel) => Promise<{ value: T; usage?: { inputTokens?: number; outputTokens?: number } }>): Promise<{ value: T; model: string; usage: TokenUsage }> {
    const tried: { spec: string; why: string }[] = [];
    for (const spec of this.o.specs) {
      try {
        await this.o.beforeCall?.(); // the daily budget: every model tried counts
        const r = await call(await model(spec, this.o.keys));
        return { value: r.value, model: spec, usage: { inputTokens: r.usage?.inputTokens, outputTokens: r.usage?.outputTokens } };
      } catch (e) {
        if (!isServiceError(e)) throw e;
        tried.push({ spec, why: String((e as Error).message ?? e).slice(0, 160) });
      }
    }
    throw new AiUnavailable(tried);
  }

  async extract(msg: InboundMessage, rules: PromptRules): Promise<{ value: LeadExtraction; model: string; usage?: TokenUsage }> {
    return this.ask(async (m) => {
      const r = await generateText({
        model: m, temperature: 0, maxRetries: 0, abortSignal: AbortSignal.timeout(this.o.timeoutMs ?? 30_000),
        toolChoice: "required", tools: { record_lead: recordLead }, instructions: systemPrompt(rules), prompt: userPrompt(msg),
      });
      const parsed = LeadReply.safeParse(r.toolCalls.find((c) => c.toolName === "record_lead")?.input);
      if (!parsed.success) throw new ModelFailure("no usable lead record");
      return { value: nullWords(parsed.data), usage: r.usage };
    });
  }

  async draft(facts: DraftFacts, rules: PromptRules): Promise<{ messages: string[]; model: string; usage?: TokenUsage }> {
    const { value, ...rest } = await this.ask(async (m) => {
      const r = await generateText({
        model: m, temperature: 0, maxRetries: 0, abortSignal: AbortSignal.timeout(Math.min(this.o.timeoutMs ?? DRAFT_TIMEOUT_MS, DRAFT_TIMEOUT_MS)),
        toolChoice: "required", tools: { write_replies: writeReplies }, instructions: draftsPrompt(rules), prompt: factsPrompt(facts),
      });
      const parsed = DraftsReply.safeParse(r.toolCalls.find((c) => c.toolName === "write_replies")?.input);
      if (!parsed.success) throw new ModelFailure("no usable replies");
      return { value: parsed.data.messages, usage: r.usage };
    });
    return { messages: value, ...rest };
  }
}
