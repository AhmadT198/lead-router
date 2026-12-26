// The edges of the system. The pipeline only talks to these; adapters (BullMQ or QStash, HubSpot or a mirror,
// real Slack or the mock) are picked by configuration. Ports and adapters, so the demo and the scaled
// deployment run the same pipeline code.
import type { DraftFacts } from "./followup";
import type { PromptRules } from "./prompt";
import type { InboundMessage, LeadExtraction } from "./schema";

export type JobName = "process-lead" | "crm-sync" | "send-followup";
export type EnqueueOptions = {
  dedupeId: string;
  delayMs?: number;
  /** A deliberate second delivery (sweeper, replay). QStash would drop a repeat id inside its dedupe window. */
  redelivery?: boolean;
};

export interface Queue {
  enqueue<T extends object>(name: JobName, payload: T, opts: EnqueueOptions): Promise<void>;
}

export interface Clock {
  now(): Date;
}
export const systemClock: Clock = { now: () => new Date() };

export interface Llm {
  /** Throws AiUnavailable when no model could answer. */
  /** `usage` is the provider's reported token count, when it gives one (recording only; the pipeline ignores it). */
  /** `liveMs` is set only on a replayed recording: how long the live model took when the answer was recorded. */
  /** `rules`: the scoring and follow-up writing rules for this call (the tenant's, or a demo board's own). */
  extract(msg: InboundMessage, rules: PromptRules): Promise<{ value: LeadExtraction; model: string; usage?: TokenUsage; liveMs?: number }>;
  /** The three replies (day 0, 2, 5), written from the checked facts only. Any failure means the built-in texts are used. */
  draft?(facts: DraftFacts, rules: PromptRules): Promise<{ messages: string[]; model: string; usage?: TokenUsage; liveMs?: number }>;
}

export interface Lock {
  /** Takes every key (already sorted) or none; returns a release function. Throws LockBusy after waitMs. */
  acquire(keys: string[], opts?: { ttlMs?: number; waitMs?: number }): Promise<() => Promise<void>>;
}
export class LockBusy extends Error {}

export type TokenUsage = { inputTokens?: number; outputTokens?: number };

export interface TokenBucket {
  /** Waits until `n` tokens are available (shared across every worker), then takes them. */
  take(n?: number): Promise<void>;
}

export type CrmContactInput = {
  key: string; // lr_key
  email: string | null;
  phone: string | null;
  name: string | null;
  company: string | null;
  nameNorm: string | null;
  companyNorm: string | null;
  domain: string | null;
  lastInboundAt: string;
  repliedAt: string | null;
};
export type CrmDealInput = {
  /** lr_deal_key: the contact key for a person's first Deal, then `<contact key>:2`, `:3`… for later requests. */
  key: string;
  /** First send of this Deal: it goes with its pipeline and stage. Later sends leave the stage to the sales team. */
  isNew: boolean;
  contactKey: string;
  name: string;
  amount: number | null;
  currency: string | null;
  tier: string;
  score: number;
  need: string;
};
export interface Crm {
  /** Upserts contacts and their current deals, and associates them. Idempotent: safe to call again. */
  upsertBatch(items: { contact: CrmContactInput; deal: CrmDealInput }[]): Promise<{ key: string; dealKey: string; contactId: string; dealId: string }[]>;
}

/** One row of the Sheets mirror; the column order is SHEET_COLUMNS in wire.ts. */
export type SheetRow = {
  leadId: string; // channel:externalId, column A
  receivedAt: string;
  channel: string;
  contactKey: string | null; // null for spam (no contact is made)
  merged: boolean;
  mergedBy: string | null;
  name: string | null;
  company: string | null;
  need: string;
  budgetAmount: number | null;
  budgetCurrency: string | null;
  timeline: string | null;
  urgency: string;
  language: string;
  score: number;
  tier: string;
  reason: string;
};
export interface SheetMirror {
  append(row: SheetRow): Promise<void>;
  /** For reconciling an append whose outcome is unknown. */
  has(leadId: string): Promise<boolean>;
  /** Several rows in one request, and the ids already there: what the batched sheet loop uses. */
  appendMany?(rows: SheetRow[]): Promise<void>;
  leadIds?(): Promise<Set<string>>;
}

export type HotLeadAlert = { leadId: string; contactKey: string; name: string | null; company: string | null; need: string; budget: string | null; score: number; channel: string;
  /** What a person should check first (see safety.ts). Set on a lead that is not hot too: then it alerts only for this. */
  review?: string };
export interface Notifier {
  hotLead(alert: HotLeadAlert): Promise<{ id: string }>;
}

export type FollowupMessage = { followupId: string; n: number; channel: string; to: { email: string | null; phone: string | null }; text: string };
export interface FollowupSender {
  send(m: FollowupMessage): Promise<{ id: string }>;
}
