// The shapes every part of Lead Router agrees on: what comes in, and what the model must hand back.
// The n8n edition parses the model's reply with the JSON Schema generated from LeadExtraction
// (prompt/lead.schema.json), so both editions accept exactly the same output.
import { z } from "zod";

export const CHANNELS = ["form", "whatsapp", "email"] as const;
export const Channel = z.enum(CHANNELS);
export type Channel = z.infer<typeof Channel>;

export const TIERS = ["hot", "warm", "cold", "spam"] as const;
export type Tier = (typeof TIERS)[number];

/** A message as it arrived, before any AI. `externalId` is the channel's own id: the idempotency key. */
export const InboundMessage = z.object({
  channel: Channel,
  externalId: z.string().min(1).max(200),
  /** What the channel itself tells us about the sender (WhatsApp profile name, From: header, form fields). */
  from: z.object({
    name: z.string().max(200).optional(),
    email: z.string().max(320).optional(),
    phone: z.string().max(40).optional(),
  }),
  body: z.string().min(1).max(4000),
  receivedAt: z.iso.datetime(),
});
export type InboundMessage = z.infer<typeof InboundMessage>;

const text = (max: number) => z.string().max(max).nullable();

/** What the model returns for one message. Every field is present; unknown is null, never a guess. */
export const LeadExtraction = z.object({
  name: text(200).describe("The sender's name as they give it, or null"),
  company: text(200).describe("Their business or organisation, or null"),
  email: text(320).describe("An email address written in the message, or null"),
  phone: text(40).describe("A phone number written in the message, or null"),
  need: z.string().max(300).describe("What they want, in one short English sentence"),
  budget: z
    .object({ amount: z.number().nonnegative(), currency: z.string().length(3).describe("ISO 4217, e.g. USD") })
    .nullable()
    .describe("Only if they state a figure; null otherwise"),
  timeline: text(100).describe("When they want it, in their terms (e.g. 'ASAP', 'Q1'), or null"),
  urgency: z.enum(["low", "medium", "high"]),
  language: z.string().min(2).max(10).describe("BCP-47 code of the message's language, e.g. en, ar, es"),
  score: z.number().int().min(0).max(100).describe("Fit and intent, 0-100, by the business's rules"),
  reason: z.string().max(300).describe("One sentence: why this score"),
  suggestedReply: z.string().max(600).describe("A short first reply in the sender's language"),
  isSpam: z.boolean().describe("True for unsolicited offers, scams, or messages that are not an inquiry"),
  followups: z.array(z.string().max(600)).length(3).optional().describe("Follow-ups for day 0, day 2 and day 5, in order"),
});
export type LeadExtraction = z.infer<typeof LeadExtraction>;

/**
 * What the model is asked for: the lead plus its three follow-up drafts (day 0, 2, 5), written by the business's
 * writing rules. Stored and fixture extractions may lack the drafts (LeadExtraction keeps them optional), and then
 * followupText falls back to the built-in texts.
 */
export const Drafts = z.array(z.string().max(600)).length(3).describe("Follow-ups for day 0, day 2 and day 5, in order");
export const LeadReply = LeadExtraction.extend({ followups: Drafts });
export type LeadReply = z.infer<typeof LeadReply>;
