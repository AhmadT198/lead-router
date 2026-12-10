// The services a lead is sent to. Each takes a base URL, so the same code talks to the mock server or the real API.
import type {
  Crm, CrmContactInput, CrmDealInput, FollowupMessage, FollowupSender, HotLeadAlert, Notifier, SheetMirror, SheetRow, TokenBucket,
} from "@lr/core";
import { SHEET_COLUMNS } from "@lr/core";

export class HttpError extends Error {
  constructor(readonly status: number, readonly body: string, readonly service: string) { super(`${service} answered ${status}: ${body.slice(0, 200)}`); }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Call = { service: string; method: string; url: string; headers?: Record<string, string>; body?: unknown; limiter?: TokenBucket; onStatus?: (s: number) => void };

/** One HTTP call with the retries every outbound service gets: 429 (honouring Retry-After) and 5xx/network. */
async function call<T>(c: Call, attempts = 6): Promise<T> {
  let last: unknown;
  for (let i = 0; i < attempts; i++) {
    await c.limiter?.take(1);
    let r: Response;
    try {
      r = await fetch(c.url, {
        method: c.method, signal: AbortSignal.timeout(15_000),
        headers: { ...(c.body !== undefined ? { "content-type": "application/json" } : {}), ...c.headers },
        body: c.body !== undefined ? JSON.stringify(c.body) : undefined,
      });
    } catch (e) { last = e; await sleep(backoff(i)); continue; }
    c.onStatus?.(r.status);
    if (r.ok) return (r.status === 204 ? undefined : await r.json()) as T;
    const text = await r.text();
    last = new HttpError(r.status, text, c.service);
    if (r.status === 429) { await sleep(retryAfterMs(r.headers.get("retry-after")) ?? backoff(i)); continue; }
    if (r.status >= 500) { await sleep(backoff(i)); continue; }
    throw last; // 4xx: retrying won't help
  }
  throw last;
}
const backoff = (i: number) => Math.min(8000, 250 * 2 ** i) * (0.5 + Math.random() / 2);
const retryAfterMs = (h: string | null) => (h && /^\d+(\.\d+)?$/.test(h) ? Number(h) * 1000 : null);

// ---------- HubSpot ----------
export type HubSpotOptions = { baseUrl: string; token: string; limiter: TokenBucket; onStatus?: (s: number) => void };
type BatchResult = { results: { id: string; properties: Record<string, string | null> }[] };

/** Three requests for any number of leads (up to 100): upsert contacts by lr_key, upsert deals by lr_contact_key, link. */
export class HubSpotCrm implements Crm {
  constructor(private o: HubSpotOptions) {}
  private req<T>(method: string, path: string, body?: unknown) {
    return call<T>({ service: "HubSpot", method, url: `${this.o.baseUrl}${path}`, headers: { authorization: `Bearer ${this.o.token}` }, body, limiter: this.o.limiter, onStatus: this.o.onStatus });
  }
  async upsertBatch(items: { contact: CrmContactInput; deal: CrmDealInput }[]) {
    if (!items.length) return [];
    // One input per key: HubSpot rejects a batch that names the same id twice. Later items win (they're newer).
    const byKey = new Map(items.map((i) => [i.contact.key, i]));
    const list = [...byKey.values()];
    const contacts = await this.req<BatchResult>("POST", "/crm/v3/objects/contacts/batch/upsert", {
      inputs: list.map(({ contact: c }) => ({ id: c.key, idProperty: "lr_key", properties: contactProps(c) })),
    });
    const deals = await this.req<BatchResult>("POST", "/crm/v3/objects/deals/batch/upsert", {
      inputs: list.map(({ deal: d }) => ({ id: d.contactKey, idProperty: "lr_contact_key", properties: dealProps(d) })),
    });
    const cid = new Map(contacts.results.map((r) => [r.properties.lr_key ?? "", r.id]));
    const did = new Map(deals.results.map((r) => [r.properties.lr_contact_key ?? "", r.id]));
    const pairs = list.map(({ contact: c }) => ({ key: c.key, contactId: cid.get(c.key) ?? "", dealId: did.get(c.key) ?? "" }));
    await this.req("POST", "/crm/v4/associations/contacts/deals/batch/create", {
      inputs: pairs.filter((p) => p.contactId && p.dealId).map((p) => ({ from: { id: p.contactId }, to: { id: p.dealId }, types: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: 4 }] })),
    });
    return pairs;
  }
  /** For the weekly keep-alive (a developer test account expires after 90 days without API calls). */
  ping() { return this.req("GET", "/account-info/v3/details"); }
}

function contactProps(c: CrmContactInput): Record<string, string | null> {
  const p: Record<string, string | null> = {
    lr_last_inbound_at: c.lastInboundAt, lr_email: c.email, email: c.email, lr_phone_e164: c.phone, phone: c.phone,
    firstname: c.name, company: c.company, lr_name_norm: c.nameNorm, lr_company_norm: c.companyNorm, lr_domain: c.domain,
  };
  if (c.repliedAt) p.lr_replied_at = c.repliedAt;
  return Object.fromEntries(Object.entries(p).filter(([, v]) => v !== null && v !== undefined));
}
function dealProps(d: CrmDealInput): Record<string, string | null> {
  return {
    dealname: d.name.slice(0, 200), amount: d.amount === null ? null : String(d.amount), deal_currency_code: d.currency,
    lr_tier: d.tier, lr_score: String(d.score), description: d.need,
  };
}

// ---------- Slack ----------
export type SlackOptions = { baseUrl: string; token: string; channel: string; channelId?: string };
export class SlackNotifier implements Notifier {
  /** conversations.history needs the channel's ID (C0…), not "#name": configured, or learned from the first post. */
  private channelId?: string;
  constructor(private o: SlackOptions) { this.channelId = o.channelId || undefined; }
  async hotLead(a: HotLeadAlert) {
    const r = await call<{ ok: boolean; ts?: string; channel?: string; error?: string }>({
      service: "Slack", method: "POST", url: `${this.o.baseUrl}/chat.postMessage`, headers: { authorization: `Bearer ${this.o.token}` },
      body: { channel: this.o.channel, text: hotLeadText(a), metadata: { event_type: "lr_hot_lead", event_payload: { leadId: a.leadId, contactKey: a.contactKey } } },
    });
    if (!r.ok) throw new HttpError(200, r.error ?? "not ok", "Slack");
    this.channelId ??= r.channel;
    return { id: r.ts ?? "" };
  }
  /**
   * Reconcile: did an earlier attempt for this lead already post? Looks for our metadata in recent history.
   * Throws when Slack won't say (missing scope, unknown channel): "can't tell" must never read as "not posted",
   * or a retry would post twice. The job retries later instead.
   */
  async alreadyPosted(leadId: string): Promise<string | null> {
    const channel = this.channelId ?? this.o.channel;
    const r = await call<{ ok: boolean; error?: string; messages?: { ts: string; metadata?: { event_payload?: { leadId?: string } } }[] }>({
      service: "Slack", method: "GET", url: `${this.o.baseUrl}/conversations.history?channel=${encodeURIComponent(channel)}&include_all_metadata=true&limit=200`,
      headers: { authorization: `Bearer ${this.o.token}` },
    });
    if (!r.ok) throw new HttpError(200, `conversations.history: ${r.error ?? "not ok"} (set SLACK_CHANNEL_ID; needs channels:history)`, "Slack");
    return r.messages?.find((m) => m.metadata?.event_payload?.leadId === leadId)?.ts ?? null;
  }
}
/** Same text as the n8n edition's Slack node. */
export function hotLeadText(a: HotLeadAlert): string {
  return `Hot lead · ${a.score}: ${a.name ?? a.contactKey}${a.company ? ` (${a.company})` : ""} – ${a.need}${a.budget ? ` Budget ${a.budget}.` : ""}`;
}

// ---------- Google Sheets ----------
export type SheetsOptions = { baseUrl: string; sheetId: string; accessToken?: () => Promise<string | null> };
export class SheetsMirror implements SheetMirror {
  constructor(private o: SheetsOptions) {}
  private async headers(): Promise<Record<string, string>> {
    const t = await this.o.accessToken?.();
    return t ? { authorization: `Bearer ${t}` } : {};
  }
  async append(row: SheetRow) {
    const r = row as unknown as Record<string, unknown>;
    await call({
      service: "Sheets", method: "POST", url: `${this.o.baseUrl}/v4/spreadsheets/${this.o.sheetId}/values/Leads!A1:append?valueInputOption=RAW`,
      headers: await this.headers(), body: { values: [SHEET_COLUMNS.map((c) => r[c] ?? "")] },
    });
  }
  async has(leadId: string) {
    const r = await call<{ values?: unknown[][] }>({ service: "Sheets", method: "GET", url: `${this.o.baseUrl}/v4/spreadsheets/${this.o.sheetId}/values/Leads!A:A`, headers: await this.headers() });
    return (r.values ?? []).some((v) => v[0] === leadId);
  }
}

// ---------- Follow-ups (WhatsApp Cloud API or email) ----------
export type FollowupOptions = { baseUrl: string; whatsappToken?: string; phoneNumberId?: string };
export class HttpFollowupSender implements FollowupSender {
  constructor(private o: FollowupOptions) {}
  async send(m: FollowupMessage) {
    if (m.channel === "whatsapp" && m.to.phone) {
      const r = await call<{ messages?: { id: string }[] }>({
        service: "WhatsApp", method: "POST", url: `${this.o.baseUrl}/whatsapp/v21.0/${this.o.phoneNumberId || "0"}/messages`,
        headers: this.o.whatsappToken ? { authorization: `Bearer ${this.o.whatsappToken}` } : {},
        body: { messaging_product: "whatsapp", to: m.to.phone.replace("+", ""), type: "text", text: { body: m.text } },
      }, 3);
      return { id: r.messages?.[0]?.id ?? "" };
    }
    if (!m.to.email) throw new Error("no address to follow up on");
    const r = await call<{ id: string }>({ service: "Mail", method: "POST", url: `${this.o.baseUrl}/mail/send`, body: { to: m.to.email, subject: "Re: your inquiry", text: m.text } }, 3);
    return { id: r.id };
  }
}
