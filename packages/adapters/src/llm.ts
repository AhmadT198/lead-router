// Reading a message into a lead record with a chain of models (the free tiers first, like the sibling demos).
// Pattern from ask-your-data (src/core/llm/chain.ts): one required tool call, its input validated by zod.
// Only a service problem (quota, outage, timeout, an unusable reply) moves on to the next model; a valid answer is
// never retried elsewhere to get a nicer one.
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { APICallError, generateText, tool, type LanguageModel } from "ai";
import { LeadReply, systemPrompt, userPrompt, type InboundMessage, type LeadExtraction, type Llm, type PromptRules, type TokenUsage } from "@lr/core";

export class ModelFailure extends Error {}
export class AiUnavailable extends Error {
  constructor(readonly tried: { spec: string; why: string }[]) { super(`No model could read the message (${tried.map((t) => t.spec).join(", ")})`); }
}

export type Keys = { google?: string; nvidia?: string; openrouter?: string; mockBaseUrl?: string };

/** "provider:model", e.g. google:gemini-3.5-flash-lite, nvidia:nvidia/nemotron-3.5-lightning-30b-a3b, mock:mock. */
export function model(spec: string, k: Keys): LanguageModel {
  const i = spec.indexOf(":");
  const provider = spec.slice(0, i), id = spec.slice(i + 1);
  if (provider === "google") return createGoogleGenerativeAI({ apiKey: k.google ?? "" })(id);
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
  async extract(msg: InboundMessage, rules: PromptRules): Promise<{ value: LeadExtraction; model: string; usage?: TokenUsage }> {
    const tried: { spec: string; why: string }[] = [];
    for (const spec of this.o.specs) {
      try {
        await this.o.beforeCall?.(); // the daily budget: every model tried counts
        const r = await generateText({
          model: model(spec, this.o.keys), temperature: 0, maxRetries: 0, abortSignal: AbortSignal.timeout(this.o.timeoutMs ?? 30_000),
          toolChoice: "required", tools: { record_lead: recordLead },
          instructions: systemPrompt(rules), prompt: userPrompt(msg),
        });
        const call = r.toolCalls.find((c) => c.toolName === "record_lead");
        const parsed = call ? LeadReply.safeParse(call.input) : null;
        if (!parsed?.success) throw new ModelFailure("no usable lead record");
        return { value: nullWords(parsed.data), model: spec, usage: { inputTokens: r.usage?.inputTokens, outputTokens: r.usage?.outputTokens } };
      } catch (e) {
        if (!isServiceError(e)) throw e;
        tried.push({ spec, why: String((e as Error).message ?? e).slice(0, 160) });
      }
    }
    throw new AiUnavailable(tried);
  }
}
