// The exact payloads each intake endpoint accepts, for both editions. Builders are used by the suite, the demo's
// "simulate" box and the k6 scripts; parsers by the production intake routes. The n8n workflow reads the same
// fields (see its "Normalize" nodes).
import { createHmac, timingSafeEqual } from "node:crypto";
import type { InboundMessage } from "./schema";

// ---- WhatsApp Cloud API webhook (Meta's shape) ----
export type WhatsAppWebhook = {
  object: "whatsapp_business_account";
  entry: {
    id: string;
    changes: {
      field: "messages";
      value: {
        messaging_product: "whatsapp";
        metadata: { display_phone_number: string; phone_number_id: string };
        contacts?: { profile: { name: string }; wa_id: string }[];
        messages?: { from: string; id: string; timestamp: string; type: string; text?: { body: string } }[];
        statuses?: unknown[];
      };
    }[];
  }[];
};

export function whatsappPayload(m: { externalId: string; phone: string; name?: string; body: string; receivedAt?: string }): WhatsAppWebhook {
  const wa = m.phone.replace(/\D/g, "");
  const ts = Math.floor(new Date(m.receivedAt ?? Date.now()).getTime() / 1000).toString();
  return {
    object: "whatsapp_business_account",
    entry: [{
      id: "0", changes: [{
        field: "messages",
        value: {
          messaging_product: "whatsapp",
          metadata: { display_phone_number: "15550000000", phone_number_id: "0" },
          contacts: [{ profile: { name: m.name ?? "" }, wa_id: wa }],
          messages: [{ from: wa, id: m.externalId, timestamp: ts, type: "text", text: { body: m.body } }],
        },
      }],
    }],
  };
}

/** Text messages only (status callbacks, images, etc. are acknowledged and ignored). */
export function parseWhatsapp(p: WhatsAppWebhook): Omit<InboundMessage, never>[] {
  const out: InboundMessage[] = [];
  for (const e of p.entry ?? []) for (const c of e.changes ?? []) {
    const v = c.value;
    for (const msg of v?.messages ?? []) {
      if (msg.type !== "text" || !msg.text?.body) continue;
      const name = v.contacts?.find((x) => x.wa_id === msg.from)?.profile.name || undefined;
      out.push({
        channel: "whatsapp", externalId: msg.id, from: { name, phone: msg.from },
        body: msg.text.body, receivedAt: new Date(Number(msg.timestamp) * 1000).toISOString(),
      });
    }
  }
  return out;
}

/** X-Hub-Signature-256: "sha256=" + HMAC-SHA256(app secret, raw body). Compared in constant time. */
export function signWhatsapp(rawBody: string, appSecret: string): string {
  return `sha256=${createHmac("sha256", appSecret).update(rawBody).digest("hex")}`;
}
export function verifyWhatsapp(rawBody: string, header: string | null, appSecret: string): boolean {
  if (!header) return false;
  const a = Buffer.from(signWhatsapp(rawBody, appSecret));
  const b = Buffer.from(header);
  return a.length === b.length && timingSafeEqual(a, b);
}

// ---- Web form ----
/** formId is made when the page renders, so a double submit is the same message. */
export type FormPayload = { formId: string; name?: string; email?: string; phone?: string; message: string; receivedAt?: string; website?: string };

export function formPayload(m: { externalId: string; name?: string; email?: string; phone?: string; body: string; receivedAt?: string }): FormPayload {
  return { formId: m.externalId, name: m.name, email: m.email, phone: m.phone, message: m.body, receivedAt: m.receivedAt };
}
export function parseForm(p: FormPayload, now = new Date()): InboundMessage {
  return {
    channel: "form", externalId: p.formId, from: { name: p.name || undefined, email: p.email || undefined, phone: p.phone || undefined },
    body: p.message, receivedAt: p.receivedAt ?? now.toISOString(),
  };
}

// ---- Email (what the Gmail poller produces from a labelled message; the n8n edition receives the same) ----
export type EmailPayload = { id: string; from: { name?: string; email: string }; subject?: string; text: string; receivedAt?: string };

export function emailPayload(m: { externalId: string; name?: string; email: string; body: string; subject?: string; receivedAt?: string }): EmailPayload {
  return { id: m.externalId, from: { name: m.name, email: m.email }, subject: m.subject ?? "Website inquiry", text: m.body, receivedAt: m.receivedAt };
}
export function parseEmail(p: EmailPayload, now = new Date()): InboundMessage {
  return {
    channel: "email", externalId: p.id, from: { name: p.from.name || undefined, email: p.from.email },
    body: p.text, receivedAt: p.receivedAt ?? now.toISOString(),
  };
}

/** Builds the wire payload for any message, so tests and load scripts can post fixtures to either edition. */
export function toWire(m: { channel: InboundMessage["channel"]; externalId: string; from: InboundMessage["from"]; body: string; receivedAt?: string }) {
  if (m.channel === "whatsapp") return whatsappPayload({ externalId: m.externalId, phone: m.from.phone ?? "", name: m.from.name, body: m.body, receivedAt: m.receivedAt });
  if (m.channel === "email") return emailPayload({ externalId: m.externalId, name: m.from.name, email: m.from.email ?? "", body: m.body, receivedAt: m.receivedAt });
  return formPayload({ externalId: m.externalId, name: m.from.name, email: m.from.email, phone: m.from.phone, body: m.body, receivedAt: m.receivedAt });
}

// ---- The Sheets mirror: one row per lead, column A = lead id. Both editions write these columns in this order. ----
export const SHEET_COLUMNS = [
  "leadId", "receivedAt", "channel", "contactKey", "merged", "mergedBy", "name", "company", "need",
  "budgetAmount", "budgetCurrency", "timeline", "urgency", "language", "score", "tier", "reason",
] as const;
export const leadId = (channel: string, externalId: string) => `${channel}:${externalId}`;
